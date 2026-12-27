import type { Announcement } from "@rx-twitter/shared";
import type { Client } from "discord.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { AnnouncementDelivery } from "#/adapters/discord/AnnouncementDelivery.js";
import type { AnnouncementService } from "#/core/services/AnnouncementService.js";
import type { BanService } from "#/core/services/BanService.js";
import type { ChannelConfigService } from "#/core/services/ChannelConfigService.js";

const announcement: Announcement = {
  id: "a1",
  title: "題",
  body: "本文",
  createdAt: "2026-12-27T00:00:00.000Z",
};

describe("AnnouncementDelivery", () => {
  let deliver: ReturnType<typeof vi.fn>;
  let sendToOwner: ReturnType<typeof vi.fn>;
  let fetchUser: ReturnType<typeof vi.fn>;
  let handler: AnnouncementDelivery;

  beforeEach(() => {
    deliver = vi.fn().mockResolvedValue({ delivered: 2, failed: 0, skipped: 1 });
    sendToOwner = vi.fn().mockResolvedValue(undefined);
    fetchUser = vi.fn().mockResolvedValue({ send: sendToOwner });
    const guilds = ["g1", "banned", "g2"].map((id) => [id, { id, ownerId: `owner-${id}` }] as const);
    handler = new AnnouncementDelivery(
      { guilds: { cache: new Map(guilds) }, users: { fetch: fetchUser } } as unknown as Client,
      { isGuildBanned: vi.fn(async (id: string) => id === "banned") } as unknown as BanService,
      {
        getAnnounceTarget: vi.fn(async (id: string) =>
          id === "g2" ? { mode: "channel", channelId: "c1" } : { mode: "dm" }
        ),
      } as unknown as ChannelConfigService,
      { deliver } as unknown as AnnouncementService,
      "bot-owner"
    );
  });

  it("BAN 済みのギルドを除き、ギルドごとの配信先へ配信する", async () => {
    await handler.deliver(announcement);

    expect(deliver).toHaveBeenCalledWith(announcement, [
      { guildId: "g1", ownerId: "owner-g1", target: { mode: "dm" } },
      { guildId: "g2", ownerId: "owner-g2", target: { mode: "channel", channelId: "c1" } },
    ]);
  });

  it("すべて配信できたら、Bot のオーナーへ結果を伝える", async () => {
    await handler.deliver(announcement);

    expect(fetchUser).toHaveBeenCalledWith("bot-owner");
    expect(sendToOwner).toHaveBeenCalledWith("お知らせ「題」を配信しました。\n成功: 2 / スキップ: 1");
  });

  it("失敗したギルドがあれば例外を投げて再配信させ、結果は伝えない", async () => {
    deliver.mockResolvedValue({ delivered: 1, failed: 1, skipped: 0 });

    await expect(handler.deliver(announcement)).rejects.toThrow("Announcement a1 had 1 failed deliveries");
    expect(sendToOwner).not.toHaveBeenCalled();
  });

  it("オーナーへ伝えられなくても、配信は成功として扱う", async () => {
    sendToOwner.mockRejectedValue(new Error("Cannot send messages to this user"));

    await expect(handler.deliver(announcement)).resolves.toBeUndefined();
  });

  describe("配信の打ち切り", () => {
    it("お知らせの題と試行回数を伝える", async () => {
      await handler.notifyDeadLetter({ streamEntryId: "1-0", reason: "max", payload: "", attempts: 6, announcement });

      expect(sendToOwner).toHaveBeenCalledWith(
        "お知らせ「題」の配信を打ち切りました（dead-letter）。\n理由: max\n試行回数: 6"
      );
    });

    it("お知らせを読み取れなかったときは、エントリ ID で伝える", async () => {
      await handler.notifyDeadLetter({ streamEntryId: "1-0", reason: "invalid JSON", payload: "{" });

      expect(sendToOwner).toHaveBeenCalledWith(
        "お知らせentry 1-0の配信を打ち切りました（dead-letter）。\n理由: invalid JSON"
      );
    });

    it("オーナーへ伝えられなくても例外を投げない", async () => {
      fetchUser.mockRejectedValue(new Error("Unknown User"));

      await expect(
        handler.notifyDeadLetter({ streamEntryId: "1-0", reason: "max", payload: "" })
      ).resolves.toBeUndefined();
    });
  });
});
