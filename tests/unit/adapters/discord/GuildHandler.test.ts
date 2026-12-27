import { ChannelType, Collection, type Guild } from "discord.js";
import { beforeEach, describe, expect, it, type Mock, type Mocked, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { GuildHandler } from "#/adapters/discord/GuildHandler.js";
import type { IGuildRepository } from "#/core/models/Guild.js";
import type { BanService } from "#/core/services/BanService.js";
import logger from "#/utils/logger.js";

const MINUTE = 60 * 1000;
const TEXT_CHANNELS = [
  { id: "c1", name: "general" },
  { id: "c4", name: "dev" },
];

describe("GuildHandler", () => {
  /** 呼ばれた順序を確かめるための記録 */
  let calls: string[];
  let now: number;
  let repository: Mocked<IGuildRepository>;
  let isGuildBanned: ReturnType<typeof vi.fn>;
  let clearCache: Mock<(guildId: string) => Promise<void>>;
  let handler: GuildHandler;

  const createGuild = (id = "g1"): Guild & { leave: ReturnType<typeof vi.fn> } =>
    ({
      id,
      name: `name-${id}`,
      leave: vi.fn().mockResolvedValue(undefined),
      channels: {
        fetch: vi.fn(async () => {
          calls.push(`fetch ${id}`);
          return new Collection<string, unknown>([
            ["c1", { id: "c1", name: "general", type: ChannelType.GuildText }],
            ["c2", { id: "c2", name: "voice", type: ChannelType.GuildVoice }],
            ["c3", null],
            ["c4", { id: "c4", name: "dev", type: ChannelType.GuildText }],
          ]);
        }),
      },
    }) as unknown as Guild & { leave: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    calls = [];
    now = 10 * MINUTE;
    const record = (name: string) =>
      vi.fn(async (id: string) => {
        calls.push(`${name} ${id}`);
      });
    repository = {
      markJoined: record("joined"),
      markLeft: record("left"),
      saveChannels: record("save"),
      isChannelRefreshRequested: vi.fn().mockResolvedValue(true),
      clearChannelRefreshRequest: record("clear"),
      deleteOrphans: vi.fn().mockResolvedValue(3),
    };
    isGuildBanned = vi.fn().mockResolvedValue(false);
    clearCache = vi.fn();
    handler = new GuildHandler(
      repository,
      { isGuildBanned } as unknown as BanService,
      { handleGuildDelete: clearCache },
      () => now
    );
  });

  describe("起動時と参加時の登録", () => {
    it("参加中の印を付けてから、テキストチャンネルだけを保存する", async () => {
      await handler.register(createGuild());

      expect(calls).toEqual(["joined g1", "fetch g1", "save g1"]);
      expect(repository.saveChannels).toHaveBeenCalledWith("g1", TEXT_CHANNELS);
    });

    it("BAN 済みのギルドからは退出し、何も保存しない", async () => {
      isGuildBanned.mockResolvedValue(true);
      const guild = createGuild();

      await handler.register(guild);

      expect(guild.leave).toHaveBeenCalledOnce();
      expect(calls).toEqual([]);
    });

    it("BAN 済みのギルドからの退出に失敗しても、例外を投げず保存もしない", async () => {
      isGuildBanned.mockResolvedValue(true);
      const guild = createGuild();
      guild.leave.mockRejectedValue(new Error("Unknown Guild"));

      await expect(handler.register(guild)).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it("チャンネルを取得できなくても、参加中の印は残し例外を投げない", async () => {
      const guild = createGuild();
      vi.mocked(guild.channels.fetch).mockRejectedValue(new Error("Missing Access"));

      await expect(handler.register(guild)).resolves.toBeUndefined();

      expect(calls).toEqual(["joined g1"]);
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe("退出", () => {
    it("印とチャンネル一覧を消し、設定のキャッシュを捨てる", async () => {
      await handler.unregister("g1");

      expect(calls).toEqual(["left g1"]);
      expect(clearCache).toHaveBeenCalledWith("g1");
    });

    it("Redis に届かなくても例外を投げない", async () => {
      repository.markLeft.mockRejectedValue(new Error("ECONNREFUSED"));

      await expect(handler.unregister("g1")).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe("定期更新", () => {
    it("1つのギルドで失敗しても、残りを更新する", async () => {
      const broken = createGuild("g1");
      vi.mocked(broken.channels.fetch).mockRejectedValue(new Error("Missing Access"));

      await handler.refreshAll([broken, createGuild("g2")]);

      expect(calls).toEqual(["fetch g2", "save g2"]);
      expect(logger.error).toHaveBeenCalledOnce();
    });
  });

  describe("Dashboard からの更新要求", () => {
    it("要求があれば更新し、保存してから要求を消す", async () => {
      await handler.refreshIfRequested(createGuild());

      expect(calls).toEqual(["fetch g1", "save g1", "clear g1"]);
    });

    it("要求が無ければ何もしない", async () => {
      repository.isChannelRefreshRequested.mockResolvedValue(false);

      await handler.refreshIfRequested(createGuild());

      expect(calls).toEqual([]);
    });

    it("同じギルドでは5分に1回だけ確認する", async () => {
      await handler.refreshIfRequested(createGuild("g1"));
      now += 5 * MINUTE - 1;
      await handler.refreshIfRequested(createGuild("g1"));
      expect(repository.isChannelRefreshRequested).toHaveBeenCalledTimes(1);

      await handler.refreshIfRequested(createGuild("g2")); // 別のギルドには影響しない
      expect(repository.isChannelRefreshRequested).toHaveBeenCalledTimes(2);

      now += 1;
      await handler.refreshIfRequested(createGuild("g1"));
      expect(repository.isChannelRefreshRequested).toHaveBeenCalledTimes(3);
    });

    it("更新に失敗したら要求を残し、例外を投げない", async () => {
      const guild = createGuild();
      vi.mocked(guild.channels.fetch).mockRejectedValue(new Error("Missing Access"));

      await expect(handler.refreshIfRequested(guild)).resolves.toBeUndefined();

      expect(repository.clearChannelRefreshRequest).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe("孤立した設定の掃除", () => {
    it("参加中のギルドを渡して掃除する", async () => {
      await handler.cleanupOrphans(["g1", "g2"]);

      expect(repository.deleteOrphans).toHaveBeenCalledWith(new Set(["g1", "g2"]));
    });

    it("失敗しても例外を投げない", async () => {
      repository.deleteOrphans.mockRejectedValue(new Error("ECONNREFUSED"));

      await expect(handler.cleanupOrphans(["g1"])).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalled();
    });
  });
});
