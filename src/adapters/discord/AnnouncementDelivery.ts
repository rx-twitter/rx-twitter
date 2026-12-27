import type { Announcement } from "@rx-twitter/shared";
import type { Client } from "discord.js";

import type { DeadLetterInfo, GuildDeliveryTarget } from "#/core/models/Announcement.js";
import type { AnnouncementService } from "#/core/services/AnnouncementService.js";
import type { BanService } from "#/core/services/BanService.js";
import type { ChannelConfigService } from "#/core/services/ChannelConfigService.js";
import logger from "#/utils/logger.js";

/**
 * 届いたお知らせを参加中のギルドへ配信し、結果を Bot のオーナーへ伝える
 */
export class AnnouncementDelivery {
  constructor(
    private readonly client: Client,
    private readonly banService: BanService,
    private readonly channelConfigService: ChannelConfigService,
    private readonly announcementService: AnnouncementService,
    private readonly ownerUserId: string
  ) {}

  /**
   * BAN 済みを除く全ギルドへ配信する
   *
   * @throws 配信に失敗したギルドがある場合。ストリーム側が再配信し、未配信のギルドだけが再試行される
   */
  async deliver(announcement: Announcement): Promise<void> {
    const summary = await this.announcementService.deliver(announcement, await this.findTargets());
    logger.info("[Announcement] Delivery finished", { announcementId: announcement.id, ...summary });

    if (summary.failed > 0) {
      throw new Error(
        `Announcement ${announcement.id} had ${summary.failed} failed deliveries (delivered: ${summary.delivered}, skipped: ${summary.skipped})`
      );
    }

    await this.notifyOwner(
      `お知らせ「${announcement.title}」を配信しました。\n` +
        `成功: ${summary.delivered} / スキップ: ${summary.skipped}`
    );
  }

  /** 配信できず打ち切ったお知らせを、オーナーへ伝える */
  async notifyDeadLetter(info: DeadLetterInfo): Promise<void> {
    const title = info.announcement?.title ? `「${info.announcement.title}」` : `entry ${info.streamEntryId}`;
    await this.notifyOwner(
      `お知らせ${title}の配信を打ち切りました（dead-letter）。\n理由: ${info.reason}` +
        (info.attempts ? `\n試行回数: ${info.attempts}` : "")
    );
  }

  private async findTargets(): Promise<GuildDeliveryTarget[]> {
    const targets: GuildDeliveryTarget[] = [];
    for (const [guildId, guild] of this.client.guilds.cache) {
      if (await this.banService.isGuildBanned(guildId)) continue;
      const target = await this.channelConfigService.getAnnounceTarget(guildId);
      targets.push({ guildId, ownerId: guild.ownerId, target });
    }
    return targets;
  }

  /** 伝えられなくても、配信の結果には影響させない */
  private async notifyOwner(content: string): Promise<void> {
    try {
      const owner = await this.client.users.fetch(this.ownerUserId);
      await owner.send(content);
    } catch (err) {
      logger.warn("[Announcement] Failed to notify owner", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
