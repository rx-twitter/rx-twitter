import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { GuildConfig } from "@rx-twitter/shared";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { ChannelConfigService, type FallbackPolicies } from "#/core/services/ChannelConfigService.js";
import { createRedisClient } from "#/infrastructure/db/redisClient.js";
import { RedisChannelConfigRepository } from "#/infrastructure/db/RedisChannelConfigRepository.js";

/**
 * 実 Redis を用いたチャンネル設定の統合テスト。
 *
 * Bot の起動・Discord イベント・メッセージハンドラは通らないため E2E ではなく、
 * Service → Repository → Redis の結合を確かめる統合テストとして扱う。
 *
 * 実行には Redis が必要なため、明示フラグ RUN_REDIS_INTEGRATION=1 のときのみ実行する。
 *   RUN_REDIS_INTEGRATION=1 REDIS_URL=redis://127.0.0.1:6390 \
 *     npx vitest run tests/integration/channel-config.test.ts
 */
const RUN = process.env.RUN_REDIS_INTEGRATION === "1";

const redis = createRedisClient(process.env.REDIS_URL || "redis://localhost:6379");

const configKey = (guildId: string): string => `app:guild:${guildId}:config`;

/** テスト間でデータが混ざらないよう、ギルドごとに一意な ID を振る */
const generateTestGuildId = (): string => `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * テスト用のギルド設定を Redis へ書き込む
 *
 * Repository と同じ接続を使う。別クライアントで書くと
 * 「書いたのに読めない」状態を作り込むことになり、結合を検証できない。
 */
const seedGuildConfig = async (guildId: string, overrides: Partial<GuildConfig> = {}): Promise<GuildConfig> => {
  const config: GuildConfig = {
    guildId,
    allowAllChannels: false,
    whitelistedChannelIds: [],
    version: 1,
    updatedAt: "2026-08-12T00:00:00.000Z",
    ...overrides,
  };

  await redis.set(configKey(guildId), JSON.stringify(config));
  return config;
};

const policies = (redisDown: "allow" | "deny", configNotFound: "allow" | "deny"): FallbackPolicies => ({
  redisDown,
  configNotFound,
});

describe.skipIf(!RUN)("チャンネル設定 (integration, real Redis)", () => {
  let repository: RedisChannelConfigRepository;
  let testGuildId: string;

  beforeAll(async () => {
    if (!redis.isOpen) await redis.connect();
  });

  afterAll(async () => {
    if (redis.isOpen) await redis.quit();
  });

  beforeEach(async () => {
    testGuildId = generateTestGuildId();
    repository = new RedisChannelConfigRepository(redis);
    await repository.start();
  });

  afterEach(async () => {
    await repository.shutdown();
    await redis.del(configKey(testGuildId)).catch(() => undefined);
  });

  const whitelistOf = async (repo: RedisChannelConfigRepository): Promise<string[] | undefined> => {
    const result = await repo.getConfig(testGuildId);
    return result.kind === "found" ? result.data.whitelistedChannelIds : undefined;
  };

  describe("設定の取得", () => {
    it("設定が存在しない場合、not_found を返す", async () => {
      const result = await repository.getConfig(testGuildId);
      expect(result.kind).toBe("not_found");
    });

    it("設定が存在する場合、found を返し Redis の内容をそのまま読み出せる", async () => {
      await seedGuildConfig(testGuildId, {
        allowAllChannels: false,
        whitelistedChannelIds: ["channel-1", "channel-2"],
      });

      const result = await repository.getConfig(testGuildId);

      expect(result.kind).toBe("found");
      if (result.kind === "found") {
        expect(result.data.allowAllChannels).toBe(false);
        expect(result.data.whitelistedChannelIds).toEqual(["channel-1", "channel-2"]);
      }
    });

    it("壊れた JSON が保存されている場合、error を返す", async () => {
      await redis.set(configKey(testGuildId), "{ broken json");

      const result = await repository.getConfig(testGuildId);

      expect(result.kind).toBe("error");
      if (result.kind === "error") {
        expect(result.error.message).toContain("JSON_PARSE_ERROR");
      }
    });
  });

  describe("チャンネル許可判定", () => {
    it("全チャンネル許可の場合、すべてのチャンネルで true を返す", async () => {
      await seedGuildConfig(testGuildId, { allowAllChannels: true });
      const service = new ChannelConfigService(repository, policies("allow", "allow"));

      expect(await service.isChannelAllowed(testGuildId, "any-channel")).toBe(true);
    });

    it("ホワイトリスト制の場合、リスト内のチャンネルのみ true を返す", async () => {
      await seedGuildConfig(testGuildId, {
        allowAllChannels: false,
        whitelistedChannelIds: ["allowed-channel"],
      });
      const service = new ChannelConfigService(repository, policies("allow", "allow"));

      expect(await service.isChannelAllowed(testGuildId, "allowed-channel")).toBe(true);
      expect(await service.isChannelAllowed(testGuildId, "not-in-list")).toBe(false);
    });

    it("設定が存在しない場合、configNotFound=allow なら true を返す", async () => {
      const service = new ChannelConfigService(repository, policies("allow", "allow"));

      expect(await service.isChannelAllowed(testGuildId, "any-channel")).toBe(true);
    });

    it("設定が存在しない場合、configNotFound=deny なら false を返す", async () => {
      const service = new ChannelConfigService(repository, policies("allow", "deny"));

      expect(await service.isChannelAllowed(testGuildId, "any-channel")).toBe(false);
    });
  });

  describe("キャッシュ無効化", () => {
    it("更新通知を受けると、更新後の設定が読み出される", async () => {
      await seedGuildConfig(testGuildId, { whitelistedChannelIds: ["old"] });
      expect(await whitelistOf(repository)).toEqual(["old"]); // キャッシュに載せる

      // Dashboard と同じ手順: 保存してから config:update を発行する
      await seedGuildConfig(testGuildId, { whitelistedChannelIds: ["new"], version: 2 });
      await redis.publish("config:update", JSON.stringify({ guildId: testGuildId, version: 2 }));

      await vi.waitFor(async () => expect(await whitelistOf(repository)).toEqual(["new"]));
    });
  });

  describe("購読用の接続", () => {
    let named: RedisChannelConfigRepository;
    let connectionName: string;

    /** 他のテストの接続と区別できるよう、購読用の接続に名前を付ける */
    const connectionIds = async (): Promise<number[]> =>
      (await redis.clientList()).filter((c) => c.name === connectionName).map((c) => c.id);

    beforeEach(() => {
      connectionName = `sub-${testGuildId}`;
      const duplicate = redis.duplicate.bind(redis);
      vi.spyOn(redis, "duplicate").mockImplementationOnce(() => duplicate({ name: connectionName }));
      named = new RedisChannelConfigRepository(redis);
    });

    afterEach(async () => {
      await named.shutdown();
      vi.restoreAllMocks();
    });

    it("切断中に変わった設定を、再接続後に読み直す（#690）", async () => {
      await named.start();
      const config = await seedGuildConfig(testGuildId, { whitelistedChannelIds: ["old"] });
      expect(await whitelistOf(named)).toEqual(["old"]);

      // 切断と保存を不可分に行い、通知は出さない。切断中に通知が失われた状態と同じになる
      const [id] = await connectionIds();
      await redis
        .multi()
        .clientKill({ filter: "ID", id })
        .set(configKey(testGuildId), JSON.stringify({ ...config, whitelistedChannelIds: ["new"], version: 2 }))
        .exec();

      await vi.waitFor(async () => expect(await whitelistOf(named)).toEqual(["new"]), 5000);
    });

    it("購読の成立を待たずに終了しても、接続を残さない（#716）", async () => {
      const starting = named.start();
      await named.shutdown();
      await starting;

      await vi.waitFor(async () => expect(await connectionIds()).toEqual([]));
    });
  });

  describe("ヘルスチェック", () => {
    it("Redis が到達可能なら performHealthCheck が true を返す", async () => {
      expect(await repository.performHealthCheck()).toBe(true);
    });
  });
});
