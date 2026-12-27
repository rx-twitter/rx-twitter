import type { Client } from "discord.js";

import type { IReplyLogger } from "#/core/models/ReplyLog.js";
import logger from "#/utils/logger.js";

/**
 * 元メッセージが消されたら、それに対する Bot の返信も消す
 */
export class MessageDeleteHandler {
  constructor(
    private readonly client: Client,
    private readonly replyLogger: IReplyLogger
  ) {}

  async handle(messageId: string): Promise<void> {
    const reply = await this.replyLogger.popReply(messageId);
    if (!reply) return;

    try {
      const channel = await this.client.channels.fetch(reply.channelId);
      if (!channel?.isTextBased()) return;

      for (const replyId of reply.replyIds) {
        try {
          const botMessage = await channel.messages.fetch(replyId);
          if (botMessage) await botMessage.delete();
        } catch (err) {
          logger.error(`Failed to delete message ${replyId}`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      await this.replyLogger.deleteReply(messageId);
    } catch (err) {
      logger.error("Failed to delete message", { error: err instanceof Error ? err.message : String(err) });
    }
  }
}
