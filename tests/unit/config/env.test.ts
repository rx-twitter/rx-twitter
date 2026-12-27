import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { loadEnv } from "#/config/env.js";
import logger from "#/utils/logger.js";

const required = {
  NODE_ENV: "production",
  PRODUCTION_TOKEN: "production-token",
  DEVELOP_TOKEN: "develop-token",
  OWNER_USER_ID: "owner-1",
  REDIS_URL: "redis://redis:6379",
};

describe("loadEnv", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("必須の値だけを渡すと、残りは既定値になる", () => {
    expect(loadEnv(required)).toEqual({
      mode: "production",
      token: "production-token",
      ownerUserId: "owner-1",
      redisUrl: "redis://redis:6379",
      replyLogTtlSeconds: 86400,
      healthPort: 9090,
      orphanCleanupEnabled: false,
      fallbackPolicies: { redisDown: "allow", configNotFound: "allow" },
    });
  });

  describe("起動モードとトークン", () => {
    it("NODE_ENV=develop では開発用のトークンを使う", () => {
      const env = loadEnv({ ...required, NODE_ENV: "develop" });

      expect(env.mode).toBe("development");
      expect(env.token).toBe("develop-token");
    });

    it.each([undefined, "staging"])("NODE_ENV=%s では本番として扱う", (nodeEnv) => {
      const env = loadEnv({ ...required, NODE_ENV: nodeEnv });

      expect(env.mode).toBe("production");
      expect(env.token).toBe("production-token");
    });

    it("トークンが無ければ起動を止める", () => {
      expect(() => loadEnv({ ...required, PRODUCTION_TOKEN: undefined })).toThrow(
        "Failed load discord token. Mode: production"
      );
    });

    it("OWNER_USER_ID が無ければ起動を止める", () => {
      expect(() => loadEnv({ ...required, OWNER_USER_ID: "" })).toThrow(
        "OWNER_USER_ID environment variable is not set"
      );
    });
  });

  describe("Redis", () => {
    it("REDIS_URL が無ければ警告して localhost を使う", () => {
      expect(loadEnv({ ...required, REDIS_URL: undefined }).redisUrl).toBe("redis://localhost:6379");
      expect(logger.warn).toHaveBeenCalledWith("REDIS_URL is not set, using default localhost");
    });

    it("REDIS_TTL を秒数として読む", () => {
      expect(loadEnv({ ...required, REDIS_TTL: "3600" }).replyLogTtlSeconds).toBe(3600);
    });
  });

  it("HEALTH_PORT をポート番号として読み、数値でなければ既定値を使う", () => {
    expect(loadEnv({ ...required, HEALTH_PORT: "8080" }).healthPort).toBe(8080);
    expect(loadEnv({ ...required, HEALTH_PORT: "abc" }).healthPort).toBe(9090);
  });

  it('ENABLE_ORPHAN_CLEANUP は文字列 "true" のときだけ有効になる', () => {
    expect(loadEnv({ ...required, ENABLE_ORPHAN_CLEANUP: "true" }).orphanCleanupEnabled).toBe(true);
    expect(loadEnv({ ...required, ENABLE_ORPHAN_CLEANUP: "1" }).orphanCleanupEnabled).toBe(false);
  });

  it("フォールバック方針を環境変数から決める", () => {
    expect(loadEnv({ ...required, REDIS_DOWN_FALLBACK: "deny" }).fallbackPolicies).toEqual({
      redisDown: "deny",
      configNotFound: "allow",
    });
  });
});
