import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { type AppRedisClient, closeRedis, createRedisClient } from "#/infrastructure/db/redisClient.js";
import { RedisAnnouncementRepository } from "#/infrastructure/db/RedisAnnouncementRepository.js";
import { AnnouncementStreamConsumer } from "#/infrastructure/stream/AnnouncementStreamConsumer.js";

/**
 * Redis に届かなくなったときに接続を閉じられるかを、実 Redis で確かめる（#738）。
 *
 * Redis 自体は止めず、間に挟んだ中継を止めて切断を起こす。
 *   RUN_REDIS_INTEGRATION=1 REDIS_URL=redis://127.0.0.1:6390 \
 *     npx vitest run tests/integration/redis-close.test.ts
 */
const RUN = process.env.RUN_REDIS_INTEGRATION === "1";
const target = new URL(process.env.REDIS_URL || "redis://localhost:6379");

describe.skipIf(!RUN)("Redis の接続を閉じる (integration, real Redis)", () => {
  let relay: Server;
  let sockets: Socket[];
  let redis: AppRedisClient;

  /** 中継を止めて、Redis に届かない状態にする */
  const cutConnection = async (): Promise<void> => {
    relay.close();
    for (const socket of sockets) socket.destroy();
    await vi.waitFor(() => expect(redis.isReady).toBe(false));
  };

  beforeEach(async () => {
    sockets = [];
    relay = createServer((inbound) => {
      const outbound = connect(Number(target.port || 6379), target.hostname);
      sockets = [...sockets, inbound, outbound];
      for (const socket of [inbound, outbound]) socket.on("error", () => undefined);
      inbound.pipe(outbound).pipe(inbound);
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    redis = createRedisClient(`redis://127.0.0.1:${(relay.address() as AddressInfo).port}`);
    await redis.connect();
  });

  afterEach(() => {
    if (redis.isOpen) redis.destroy();
    relay.close();
    for (const socket of sockets) socket.destroy();
  });

  it("つながっているときは、送信済みの命令の完了を待って閉じる", async () => {
    const pending = redis.ping();

    await closeRedis(redis);

    await expect(pending).resolves.toBe("PONG");
    expect(redis.isOpen).toBe(false);
  });

  it("切断中でも、再接続を待たずに閉じる", { timeout: 3000 }, async () => {
    await cutConnection();

    await closeRedis(redis);

    expect(redis.isOpen).toBe(false);
  });

  it("切断中でも、お知らせの受信を止められる", { timeout: 3000 }, async () => {
    const consumer = new AnnouncementStreamConsumer(redis, async () => undefined, new RedisAnnouncementRepository(redis), {
      blockMs: 200,
    });
    await consumer.start();
    await cutConnection();

    await consumer.shutdown();

    expect(consumer.getStatus()).toEqual({ running: false, connected: false, healthy: false });
  });
});
