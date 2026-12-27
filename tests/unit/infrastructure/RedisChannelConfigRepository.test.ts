import { EventEmitter } from "node:events";

import type { GuildConfig } from "@rx-twitter/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { RedisChannelConfigRepository } from "#/infrastructure/db/RedisChannelConfigRepository.js";
import type { AppRedisClient } from "#/infrastructure/db/redisClient.js";
import logger from "#/utils/logger.js";

const DEGRADED_CHECK_MS = 30 * 1000;

/**
 * 購読用の接続のフェイク。
 *
 * node-redis は再接続すると購読をやり直し、それが済んでから ready を出す。
 * disconnect() と reconnect() でこの順序を再現する。
 */
class FakeSubscriber extends EventEmitter {
  isOpen = false;
  isReady = false;
  listener: ((message: string) => void) | undefined;

  connect = vi.fn(async () => {
    this.isOpen = true;
    this.isReady = true;
    this.emit("ready");
  });
  subscribe = vi.fn(async (_channel: string, listener: (message: string) => void) => {
    this.listener = listener;
  });
  unsubscribe = vi.fn(async () => undefined);
  quit = vi.fn(async () => {
    this.isOpen = false;
    this.isReady = false;
  });
  destroy = vi.fn(() => {
    this.isOpen = false;
    this.isReady = false;
  });

  disconnect(): void {
    this.isReady = false;
    this.emit("error", new Error("Socket closed unexpectedly"));
  }

  reconnect(): void {
    this.isReady = true;
    this.emit("ready");
  }
}

const config = (overrides: Partial<GuildConfig> = {}): GuildConfig => ({
  guildId: "guild-1",
  allowAllChannels: true,
  whitelistedChannelIds: [],
  version: 1,
  updatedAt: "2026-12-27T00:00:00.000Z",
  ...overrides,
});

describe("RedisChannelConfigRepository", () => {
  let subscriber: FakeSubscriber;
  let redis: { get: ReturnType<typeof vi.fn>; ping: ReturnType<typeof vi.fn>; duplicate: () => FakeSubscriber };
  let repository: RedisChannelConfigRepository;

  const versionOf = async (): Promise<number | undefined> => {
    const result = await repository.getConfig("guild-1");
    return result.kind === "found" ? result.data.version : undefined;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    subscriber = new FakeSubscriber();
    redis = {
      get: vi.fn().mockResolvedValue(JSON.stringify(config())),
      ping: vi.fn().mockResolvedValue("PONG"),
      duplicate: () => subscriber,
    };
    repository = new RedisChannelConfigRepository(redis as unknown as AppRedisClient);
  });

  afterEach(async () => {
    await repository.shutdown();
    vi.useRealTimers();
  });

  it("作っただけでは購読を始めない", () => {
    expect(subscriber.connect).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("更新通知", () => {
    it("通知を受けたギルドの設定を読み直す", async () => {
      await repository.start();
      expect(await versionOf()).toBe(1);

      redis.get.mockResolvedValue(JSON.stringify(config({ version: 2 })));
      expect(await versionOf()).toBe(1); // 通知が届くまではキャッシュを返す

      subscriber.listener?.(JSON.stringify({ guildId: "guild-1", version: 2 }));
      expect(await versionOf()).toBe(2);
    });
  });

  describe("購読の切断と再接続（#690）", () => {
    it("切断中は劣化モードとして警告する", async () => {
      await repository.start();
      subscriber.disconnect();

      await vi.advanceTimersByTimeAsync(DEGRADED_CHECK_MS);

      expect(logger.warn).toHaveBeenCalledWith("[ConfigRepo] Running in degraded mode (Pub/Sub unavailable)");
    });

    it("再接続したら劣化モードから戻る", async () => {
      await repository.start();
      subscriber.disconnect();
      subscriber.reconnect();

      await vi.advanceTimersByTimeAsync(DEGRADED_CHECK_MS * 2);

      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("切断中に変わった設定を、再接続後に読み直す", async () => {
      await repository.start();
      expect(await versionOf()).toBe(1);

      subscriber.disconnect();
      redis.get.mockResolvedValue(JSON.stringify(config({ version: 2 })));
      subscriber.reconnect();

      expect(await versionOf()).toBe(2);
    });

    it("購読を始められなければ劣化モードで動く", async () => {
      subscriber.subscribe.mockRejectedValue(new Error("NOPERM"));
      await repository.start();

      await vi.advanceTimersByTimeAsync(DEGRADED_CHECK_MS);

      expect(logger.warn).toHaveBeenCalledWith("[ConfigRepo] Running in degraded mode (Pub/Sub unavailable)");
    });
  });

  describe("終了処理（#716）", () => {
    it("購読中に終了すると、購読をやめて接続を閉じる", async () => {
      await repository.start();
      await repository.shutdown();

      expect(subscriber.unsubscribe).toHaveBeenCalled();
      expect(subscriber.isOpen).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("接続の途中で終了しても、タイマーと接続を残さない", async () => {
      let failConnect: (error: Error) => void = () => undefined;
      subscriber.connect.mockImplementation(() => {
        subscriber.isOpen = true;
        return new Promise<void>((_, reject) => {
          failConnect = reject;
        });
      });
      subscriber.destroy.mockImplementation(() => {
        subscriber.isOpen = false;
        failConnect(new Error("The client is closed"));
      });

      const starting = repository.start();
      await repository.shutdown();
      await starting;

      expect(subscriber.isOpen).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(logger.error).not.toHaveBeenCalled(); // 意図した終了なので失敗として扱わない
    });

    it("購読の成立を待つ間に終了しても、タイマーを残さない", async () => {
      let finishSubscribe: () => void = () => undefined;
      subscriber.subscribe.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishSubscribe = resolve;
          })
      );

      const starting = repository.start();
      await vi.waitFor(() => expect(subscriber.subscribe).toHaveBeenCalled());
      await repository.shutdown();
      finishSubscribe();
      await starting;

      expect(subscriber.isOpen).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("5分を過ぎたキャッシュは、次の取得のあとに読み直す", async () => {
    let now = 0;
    repository = new RedisChannelConfigRepository(redis as unknown as AppRedisClient, () => now);
    expect(await versionOf()).toBe(1);
    redis.get.mockResolvedValue(JSON.stringify(config({ version: 2 })));

    now = 5 * 60 * 1000 - 1;
    await versionOf();
    expect(await versionOf()).toBe(1);

    now = 5 * 60 * 1000;
    await versionOf(); // この取得は古い値を返し、裏で読み直す
    await vi.waitFor(async () => expect(await versionOf()).toBe(2));
  });

  describe("performHealthCheck", () => {
    it("PING に PONG が返れば true", async () => {
      expect(await repository.performHealthCheck()).toBe(true);
    });

    it("PONG 以外が返れば false", async () => {
      redis.ping.mockResolvedValue("");
      expect(await repository.performHealthCheck()).toBe(false);
    });

    it("Redis に届かなければ false", async () => {
      redis.ping.mockRejectedValue(new Error("ECONNREFUSED"));
      expect(await repository.performHealthCheck()).toBe(false);
    });
  });
});
