import { ChannelType, type Guild } from "discord.js";

import type { IGuildRepository, TextChannelInfo } from "#/core/models/Guild.js";
import type { BanService } from "#/core/services/BanService.js";
import logger from "#/utils/logger.js";

/** 更新の求めを、同じギルドで確認する最短の間隔 */
const REFRESH_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/**
 * ギルドの参加・退出と、Dashboard に見せるチャンネル一覧を扱う
 *
 * どの処理も、失敗したら記録して続ける。1つのギルドの失敗で Bot 全体を止めない。
 */
export class GuildHandler {
  private readonly lastRefreshChecks: Map<string, number> = new Map();

  constructor(
    private readonly repository: IGuildRepository,
    private readonly banService: BanService,
    /** 設定のキャッシュを持つ側。退出したギルドのぶんを捨てる */
    private readonly configCache: { handleGuildDelete(guildId: string): Promise<void> },
    private readonly now: () => number = () => Date.now()
  ) {}

  /** 起動時と参加時に、ギルドを登録する。BAN 済みならすぐに退出する */
  async register(guild: Guild): Promise<void> {
    if (await this.banService.isGuildBanned(guild.id)) {
      await this.leaveBanned(guild);
      return;
    }

    try {
      await this.repository.markJoined(guild.id);
      const count = await this.saveTextChannels(guild);
      logger.info(`[Guild] Registered guild ${guild.id} (${guild.name}), ${count} text channels cached`);
    } catch (err) {
      logger.error(`[Guild] Failed to register guild ${guild.id}:`, err);
    }
  }

  /** 退出したギルドの記録を消す。設定は残す */
  async unregister(guildId: string): Promise<void> {
    try {
      await this.repository.markLeft(guildId);
      await this.configCache.handleGuildDelete(guildId);
      logger.info(`[Guild] Left guild ${guildId}, joined flag and channels cache cleared (config preserved)`);
    } catch (err) {
      logger.error(`[Guild] Failed to unregister guild ${guildId}:`, err);
    }
  }

  /** すべてのギルドのチャンネル一覧を取り直す */
  async refreshAll(guilds: Iterable<Guild>): Promise<void> {
    for (const guild of guilds) {
      try {
        await this.saveTextChannels(guild);
        logger.debug(`[Guild] Refreshed channels for guild ${guild.id}`);
      } catch (err) {
        logger.error(`[Guild] Failed to refresh channels for guild ${guild.id}:`, err);
      }
    }
  }

  /** Dashboard が求めていれば、チャンネル一覧を取り直す。メッセージの受信ごとに呼んでよい */
  async refreshIfRequested(guild: Guild): Promise<void> {
    const now = this.now();
    if (now - (this.lastRefreshChecks.get(guild.id) ?? 0) < REFRESH_CHECK_INTERVAL_MS) return;
    this.lastRefreshChecks.set(guild.id, now);

    try {
      if (!(await this.repository.isChannelRefreshRequested(guild.id))) return;

      const count = await this.saveTextChannels(guild);
      await this.repository.clearChannelRefreshRequest(guild.id);
      logger.info(`[Guild] Refreshed channels for guild ${guild.id} by request (${count} channels)`);
    } catch (err) {
      logger.error(`[Guild] Failed to check/refresh channels for guild ${guild.id}:`, err);
    }
  }

  /** 参加していないギルドの記録を、設定も含めて消す */
  async cleanupOrphans(joinedGuildIds: Iterable<string>): Promise<void> {
    try {
      const deletedCount = await this.repository.deleteOrphans(new Set(joinedGuildIds));
      logger.info("[Guild] Orphan cleanup completed", { deletedCount });
    } catch (err) {
      logger.error("[Guild] Failed to cleanup orphaned guilds:", err);
    }
  }

  private async leaveBanned(guild: Guild): Promise<void> {
    logger.warn(`[Guild] Guild ${guild.id} (${guild.name}) is banned, leaving immediately`);
    try {
      await guild.leave();
    } catch (err) {
      logger.error(`[Guild] Failed to leave banned guild ${guild.id}:`, err);
    }
  }

  /** @returns 保存したチャンネルの数 */
  private async saveTextChannels(guild: Guild): Promise<number> {
    const channels: TextChannelInfo[] = [];
    for (const channel of (await guild.channels.fetch()).values()) {
      if (channel?.type === ChannelType.GuildText) {
        channels.push({ id: channel.id, name: channel.name });
      }
    }
    await this.repository.saveChannels(guild.id, channels);
    return channels.length;
  }
}
