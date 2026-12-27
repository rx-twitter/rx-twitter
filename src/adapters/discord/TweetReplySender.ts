import { DEFAULT_EMBED_VERSION, type EmbedVersion } from "@rx-twitter/shared";
import {
  AttachmentBuilder,
  ChannelType,
  type Message,
  type MessageCreateOptions,
  MessageFlags,
  type MessageReplyOptions,
} from "discord.js";

import type { IReplyLogger } from "#/core/models/ReplyLog.js";
import type { Tweet, TweetMedia } from "#/core/models/Tweet.js";
import type { ChannelConfigService } from "#/core/services/ChannelConfigService.js";
import type { MediaHandler } from "#/core/services/MediaHandler.js";
import logger from "#/utils/logger.js";

import type { ComponentsV2Builder } from "./ComponentsV2Builder.js";
import type { DiscordEmbedBuilder } from "./EmbedBuilder.js";
import type { SpoilerReply } from "./SpoilerReply.js";
import type { VideoAttachments } from "./VideoAttachments.js";

/** 上限超過の通知を消すまでの時間 */
const NOTICE_LIFETIME_MS = 10_000;

const NO_PING = { repliedUser: false };

export interface TweetReplySenderDependencies {
  replyLogger: IReplyLogger;
  channelConfigService: ChannelConfigService;
  embedBuilder: DiscordEmbedBuilder;
  componentsV2Builder: ComponentsV2Builder;
  mediaHandler: MediaHandler;
  videoAttachments: VideoAttachments;
  spoilerReply: SpoilerReply;
}

/**
 * 元メッセージへの返信を送り、元メッセージの削除時に消せるよう記録する
 */
export class TweetReplySender {
  constructor(private readonly deps: TweetReplySenderDependencies) {}

  /** ギルドの設定に応じた表示方式で、ポストの内容を返信する */
  async sendTweet(message: Message, tweet: Tweet, isSpoiler: boolean): Promise<void> {
    if ((await this.getEmbedVersion(message.guildId)) === "v2") {
      await this.sendV2(message, tweet, isSpoiler);
    } else if (isSpoiler) {
      await this.sendV1Spoiler(message, tweet);
    } else {
      await this.sendV1(message, tweet);
    }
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

  /** guild 外（DM 等）は既定に従う */
  private async getEmbedVersion(guildId: string | null): Promise<EmbedVersion> {
    return guildId ? this.deps.channelConfigService.getEmbedVersion(guildId) : DEFAULT_EMBED_VERSION;
  }

  /**
   * Components v2 で送信する
   *
   * 動画は元の URL をそのままギャラリーへ埋め込む。ダウンロードも添付も行わないため、
   * アップロード上限の影響を受けない。スポイラーは Container のぼかしで表現する。
   */
  private async sendV2(message: Message, tweet: Tweet, isSpoiler: boolean): Promise<void> {
    const videoUrls = this.deps.mediaHandler.filterVideos(tweet.media).map((video) => video.url);
    const container = this.deps.componentsV2Builder.build({ tweet, videoUrls, spoiler: isSpoiler });

    // IsComponentsV2 を立てたメッセージでは content も embeds も使えない
    await this.reply(message, { flags: MessageFlags.IsComponentsV2, components: [container] });
  }

  /** 動画を先にチャンネルへ投稿し、Embed を返信する */
  private async sendV1(message: Message, tweet: Tweet): Promise<void> {
    const embeds = this.deps.embedBuilder.build(tweet);
    const mediaMessageIds = tweet.media.length > 0 ? await this.postVideos(message, tweet.media) : [];
    await this.reply(message, { embeds }, mediaMessageIds);
  }

  private async sendV1Spoiler(message: Message, tweet: Tweet): Promise<void> {
    const { embedBuilder, spoilerReply } = this.deps;
    const embeds = embedBuilder.build(tweet);
    const prompt = await this.reply(message, spoilerReply.buildPrompt(message.id));
    spoilerReply.listen(prompt, message.id, { embeds, media: tweet.media, guild: message.guild });
  }

  /**
   * 動画をチャンネルへ投稿する。大きすぎるものは URL を投稿する
   *
   * @returns 投稿したメッセージの ID。途中で失敗しても、そこまでのぶんを返す
   */
  private async postVideos(message: Message, media: TweetMedia[]): Promise<string[]> {
    const messageIds: string[] = [];
    try {
      await this.deps.videoAttachments.withVideos(media, message.guild, async ({ files, tooLarge }) => {
        const attachments = files.map((file) => new AttachmentBuilder(file.path, { name: "mediaFile.mp4" }));
        const posts = [...(attachments.length > 0 ? [{ files: attachments }] : []), ...tooLarge.map(({ url }) => url)];
        for (const post of posts) {
          const id = await this.postToTextChannel(message, post);
          if (id) messageIds.push(id);
        }
      });
    } catch (error) {
      logger.error("Error handling media", { error: error instanceof Error ? error.message : String(error) });
      await this.postToTextChannel(message, "ファイルの送信に失敗しました");
    }
    return messageIds;
  }

  /** @returns 投稿したメッセージの ID。サーバーのテキストチャンネル以外には投稿しない */
  private async postToTextChannel(message: Message, post: string | MessageCreateOptions): Promise<string | undefined> {
    if (message.channel.type !== ChannelType.GuildText) return undefined;
    return (await message.channel.send(post)).id;
  }

  /** @param relatedMessageIds 返信と一緒に消すメッセージ */
  private async reply(
    message: Message,
    payload: MessageReplyOptions,
    relatedMessageIds: string[] = []
  ): Promise<Message> {
    const reply = await message.reply({ ...payload, allowedMentions: NO_PING });
    await this.deps.replyLogger.logReply(message.id, {
      replyIds: [reply.id, ...relatedMessageIds],
      channelId: message.channelId,
    });
    return reply;
  }
}
