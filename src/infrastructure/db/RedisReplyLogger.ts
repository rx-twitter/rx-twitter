import type { IReplyLogger, ReplyInfo } from "#/core/models/ReplyLog.js";
import type { AppRedisClient } from "#/infrastructure/db/redisClient.js";
import logger from "#/utils/logger.js";

/**
 * Redisを使用したReplyLogger実装
 */
export class RedisReplyLogger implements IReplyLogger {
  constructor(
    private readonly redis: AppRedisClient,
    /** 記録を保持する秒数 */
    private readonly ttl: number
  ) {}

  async logReply(origMsgId: string, info: ReplyInfo): Promise<void> {
    await this.redis.set(`replymap:${origMsgId}`, JSON.stringify(info), {
      EX: this.ttl,
    });
  }

  async popReply(origMsgId: string): Promise<ReplyInfo | null> {
    try {
      const json = await this.redis.get(`replymap:${origMsgId}`);
      if (!json) return null;

      return JSON.parse(json);
    } catch (err) {
      logger.error(`Failed to parse reply data for ${origMsgId}`, {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async deleteReply(origMsgId: string): Promise<void> {
    await this.redis.del(`replymap:${origMsgId}`);
  }
}
