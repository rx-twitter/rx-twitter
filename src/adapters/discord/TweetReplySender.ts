import { type Message, MessageFlags, type MessageReplyOptions } from "discord.js";

import type { IReplyLogger } from "#/core/models/ReplyLog.js";
import type { Tweet } from "#/core/models/Tweet.js";
import logger from "#/utils/logger.js";

import type { ComponentsV2Builder } from "./ComponentsV2Builder.js";

/** 上限超過の通知を消すまでの時間 */
const NOTICE_LIFETIME_MS = 10_000;

const NO_PING = { repliedUser: false };

/**
 * 元メッセージへの返信を送り、元メッセージの削除時に消せるよう記録する
 */
export class TweetReplySender {
  constructor(
    private readonly replyLogger: IReplyLogger,
    private readonly componentsV2Builder: ComponentsV2Builder
  ) {}

  /**
   * ポストの内容を返信する
   *
   * 動画は元の URL をそのままギャラリーへ埋め込む。ダウンロードも添付も行わないため、
   * アップロード上限の影響を受けない。スポイラーは Container のぼかしで表現する。
   */
  async sendTweet(message: Message, tweet: Tweet, isSpoiler: boolean): Promise<void> {
    const videoUrls = tweet.media.filter((media) => media.type === "video").map((video) => video.url);
    const container = this.componentsV2Builder.build({ tweet, videoUrls, spoiler: isSpoiler });

    // IsComponentsV2 を立てたメッセージでは content も embeds も使えない
    await this.reply(message, { flags: MessageFlags.IsComponentsV2, components: [container] });
  }

  /** 展開できなかった理由などを返信する */
  async sendText(message: Message, content: string): Promise<void> {
    await this.reply(message, { content });
  }

  /**
   * 上限を超えて無視した件数を返信し、約10秒後に消す
   *
   * 補助的な通知なので、失敗しても記録だけして続ける。
   */
  async sendIgnoredNotice(message: Message, ignoredCount: number, totalCount: number): Promise<void> {
    try {
      const notice = await message.reply({
        content: `${totalCount}件のうち${ignoredCount}件は上限超過のため無視しました。`,
        allowedMentions: NO_PING,
      });
      setTimeout(() => void this.deleteNotice(notice), NOTICE_LIFETIME_MS);
    } catch (error) {
      logger.error("[TweetReplySender] 上限超過通知の送信に失敗しました", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async deleteNotice(notice: Message): Promise<void> {
    try {
      await notice.delete();
    } catch (error) {
      logger.warn("[TweetReplySender] 上限超過通知の削除に失敗しました", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async reply(message: Message, payload: MessageReplyOptions): Promise<void> {
    const reply = await message.reply({ ...payload, allowedMentions: NO_PING });
    await this.replyLogger.logReply(message.id, { replyIds: [reply.id], channelId: message.channelId });
  }
}
