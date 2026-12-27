import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AppRedisClient } from "#/infrastructure/db/redisClient.js";
import { RedisGuildRepository } from "#/infrastructure/db/RedisGuildRepository.js";

const redis = {
  get: vi.fn(),
  set: vi.fn(),
  setEx: vi.fn(),
  del: vi.fn(),
  scan: vi.fn(),
};

describe("RedisGuildRepository", () => {
  const repository = new RedisGuildRepository(redis as unknown as AppRedisClient);

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("参加中の印を付ける", async () => {
    await repository.markJoined("g1");

    expect(redis.set).toHaveBeenCalledWith("app:guild:g1:joined", "1");
  });

  it("チャンネル一覧を1時間だけ保存する", async () => {
    await repository.saveChannels("g1", [{ id: "c1", name: "general" }]);

    expect(redis.setEx).toHaveBeenCalledWith("app:guild:g1:channels", 3600, '[{"id":"c1","name":"general"}]');
  });

  it("退出したギルドの印とチャンネル一覧を消し、設定は残す", async () => {
    await repository.markLeft("g1");

    expect(redis.del.mock.calls.flat()).toEqual(["app:guild:g1:joined", "app:guild:g1:channels"]);
  });

  it("チャンネル更新の要求を読み、済んだら消す", async () => {
    redis.get.mockResolvedValueOnce("1").mockResolvedValueOnce(null);

    expect(await repository.isChannelRefreshRequested("g1")).toBe(true);
    expect(await repository.isChannelRefreshRequested("g1")).toBe(false);
    await repository.clearChannelRefreshRequest("g1");

    expect(redis.get).toHaveBeenCalledWith("app:guild:g1:channels:refresh");
    expect(redis.del).toHaveBeenCalledWith("app:guild:g1:channels:refresh");
  });

  it("参加していないギルドのキーだけを、SCAN を最後まで辿って消す", async () => {
    redis.scan
      .mockResolvedValueOnce({ cursor: "7", keys: ["app:guild:g1:joined", "app:guild:gone1:joined"] })
      .mockResolvedValueOnce({ cursor: "0", keys: ["app:guild:gone2:joined"] });

    expect(await repository.deleteOrphans(new Set(["g1"]))).toBe(2);

    expect(redis.scan.mock.calls.map(([cursor]) => cursor)).toEqual(["0", "7"]);
    expect(redis.del.mock.calls.flat()).toEqual([
      "app:guild:gone1:joined",
      "app:guild:gone1:config",
      "app:guild:gone1:channels",
      "app:guild:gone2:joined",
      "app:guild:gone2:config",
      "app:guild:gone2:channels",
    ]);
  });
});
