import type { IGuildRepository, TextChannelInfo } from "#/core/models/Guild.js";
import type { AppRedisClient } from "#/infrastructure/db/redisClient.js";

const CHANNELS_TTL_SECONDS = 60 * 60;

const joinedKey = (guildId: string): string => `app:guild:${guildId}:joined`;
const configKey = (guildId: string): string => `app:guild:${guildId}:config`;
const channelsKey = (guildId: string): string => `app:guild:${guildId}:channels`;
const refreshKey = (guildId: string): string => `app:guild:${guildId}:channels:refresh`;

/**
 * Redis を使用した IGuildRepository 実装
 */
export class RedisGuildRepository implements IGuildRepository {
  constructor(private readonly redis: AppRedisClient) {}

  async markJoined(guildId: string): Promise<void> {
    await this.redis.set(joinedKey(guildId), "1");
  }

  async markLeft(guildId: string): Promise<void> {
    await this.redis.del(joinedKey(guildId));
    await this.redis.del(channelsKey(guildId));
  }

  async saveChannels(guildId: string, channels: TextChannelInfo[]): Promise<void> {
    await this.redis.setEx(channelsKey(guildId), CHANNELS_TTL_SECONDS, JSON.stringify(channels));
  }

  async isChannelRefreshRequested(guildId: string): Promise<boolean> {
    return Boolean(await this.redis.get(refreshKey(guildId)));
  }

  async clearChannelRefreshRequest(guildId: string): Promise<void> {
    await this.redis.del(refreshKey(guildId));
  }

  async deleteOrphans(joinedGuildIds: ReadonlySet<string>): Promise<number> {
    let cursor = "0";
    let deletedCount = 0;

    do {
      // KEYS は Redis を止めてしまうため、SCAN で少しずつ取得する
      const result = await this.redis.scan(cursor, { MATCH: joinedKey("*"), COUNT: 100 });
      cursor = result.cursor;

      for (const key of result.keys) {
        const guildId = key.split(":")[2]; // app:guild:{id}:joined
        if (joinedGuildIds.has(guildId)) continue;

        await this.redis.del(joinedKey(guildId));
        await this.redis.del(configKey(guildId));
        await this.redis.del(channelsKey(guildId));
        deletedCount++;
      }
    } while (cursor !== "0");

    return deletedCount;
  }
}
