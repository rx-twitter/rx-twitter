import { DEFAULT_MAX_URLS_PER_MESSAGE } from "@rx-twitter/shared";
import { ChannelType, type Client, DiscordAPIError, type Message } from "discord.js";

import type { ITwitterAdapter } from "#/adapters/twitter/TweetFetcher.js";
import type { Tweet } from "#/core/models/Tweet.js";
import type { ArticlePostService } from "#/core/services/ArticlePostService.js";
import type { BanService } from "#/core/services/BanService.js";
import type { ChannelConfigService } from "#/core/services/ChannelConfigService.js";
import type { TweetProcessor } from "#/core/services/TweetProcessor.js";
import logger from "#/utils/logger.js";

import type { GuildHandler } from "./GuildHandler.js";
import type { TweetReplySender } from "./TweetReplySender.js";

export interface MessageHandlerDependencies {
  processor: TweetProcessor;
  twitterAdapter: ITwitterAdapter;
  replySender: TweetReplySender;
  channelConfigService: ChannelConfigService;
  banService: BanService;
  articlePostService: ArticlePostService;
  guildHandler: GuildHandler;
}

/**
 * Discordメッセージハンドラー
 * メッセージに含まれるツイートURLを取り出し、内容を返信する
 */
export class MessageHandler {
  constructor(private readonly deps: MessageHandlerDependencies) {}

  /**
   * メッセージを処理してツイートの内容を返信
   * @param client Discordクライアント
   * @param message 受信メッセージ
   */
  async handleMessage(client: Client, message: Message): Promise<void> {
    if (!(await this.shouldHandle(client, message))) return;

    if (message.guild) {
      // 失敗は GuildHandler が記録する。返信を待たせないよう完了は待たない
      void this.deps.guildHandler.refreshIfRequested(message.guild);
    }

    const urls = this.deps.processor.extractUrls(message.content);
    if (urls.length === 0) return;

    const startTime = Date.now();
    logger.info("Message received with Twitter URLs", { urlCount: urls.length });

    // タイピングインジケーターを表示
    if (message.channel.type === ChannelType.GuildText) {
      await message.channel.sendTyping();
    }

    const { spoiler, normal } = this.deps.processor.categorizeBySpoiler(urls, message.content);
    const normalSuccessCount = await this.processUrls(message, normal, false);
    const spoilerSuccessCount = await this.processUrls(message, spoiler, true);

    logger.info("Message processing completed", {
      messageId: message.id,
      totalUrls: urls.length,
      duration: `${Date.now() - startTime}ms`,
    });

    // 1件以上展開できた場合のみ元メッセージの埋め込みを抑制
    if (normalSuccessCount + spoilerSuccessCount > 0) {
      await message.suppressEmbeds(true);
    }
  }

  /** Bot の発言、BAN 済みのユーザー、許可されていないチャンネルは扱わない */
  private async shouldHandle(client: Client, message: Message): Promise<boolean> {
    if (message.author.bot || message.author.id === client.user?.id) return false;

    if (await this.deps.banService.isUserBanned(message.author.id)) {
      logger.debug(`[MessageHandler] User ${message.author.id} is banned, ignoring message`);
      return false;
    }

    if (!message.guildId) return true;

    const isAllowed = await this.deps.channelConfigService.isChannelAllowed(message.guildId, message.channelId);
    if (!isAllowed) {
      logger.debug(
        `[MessageHandler] Channel ${message.channelId} in guild ${message.guildId} is not whitelisted, ignoring`
      );
    }
    return isAllowed;
  }

  /**
   * 上限までの URL を順に処理する。1件の失敗で残りを止めない
   * @returns 展開できた件数
   */
  private async processUrls(message: Message, urls: string[], isSpoiler: boolean): Promise<number> {
    if (urls.length === 0) return 0;

    const accepted = urls.slice(0, await this.getUrlLimit(message.guildId));

    let successCount = 0;
    for (const url of accepted) {
      try {
        if (await this.processSingleUrl(message, url, isSpoiler)) {
          successCount++;
        }
      } catch (error) {
        logger.error(`Failed to process URL ${url}`, {
          error: error instanceof Error ? error.message : String(error),
          messageId: message.id,
          url,
          ...(error instanceof DiscordAPIError ? { httpStatus: error.status, code: error.code } : {}),
        });
        await this.deps.replySender.sendText(message, "ツイートの処理中にエラーが発生しました。");
      }
    }

    if (accepted.length < urls.length) {
      await this.deps.replySender.sendIgnoredNotice(message, urls.length - accepted.length, urls.length);
    }

    return successCount;
  }

  /** guild 外（DM 等）は既定に従う */
  private async getUrlLimit(guildId: string | null): Promise<number> {
    return guildId ? this.deps.channelConfigService.getMaxUrlsPerMessage(guildId) : DEFAULT_MAX_URLS_PER_MESSAGE;
  }

  /** @returns 展開できたか */
  private async processSingleUrl(message: Message, url: string, isSpoiler: boolean): Promise<boolean> {
    const { replySender, twitterAdapter } = this.deps;

    const postUrl = await this.resolvePostUrl(url);
    if (!postUrl) {
      await replySender.sendText(message, "記事情報を取得できませんでした。記事の共有元ポストURLを送信してください。");
      return false;
    }

    const tweet = await twitterAdapter.fetchTweet(postUrl);
    if (!tweet) {
      await replySender.sendText(message, "ツイートの取得に失敗しました。");
      return false;
    }

    await this.rememberArticle(tweet);
    await replySender.sendTweet(message, tweet, isSpoiler);
    return true;
  }

  /**
   * 記事の URL なら、その記事を共有したポストの URL に置き換える
   * @returns 共有元のポストが分からなければ undefined
   */
  private async resolvePostUrl(url: string): Promise<string | undefined> {
    const articleId = this.deps.processor.extractArticleId(url);
    return articleId ? this.deps.articlePostService.resolve(articleId) : url;
  }

  /** 後で記事の URL が貼られたときのために、共有元のポストを記録する。失敗しても返信は続ける */
  private async rememberArticle(tweet: Tweet): Promise<void> {
    if (!tweet.article?.id) return;

    try {
      await this.deps.articlePostService.remember(tweet.article.id, tweet.url);
    } catch (error) {
      logger.error("記事の共有元ポストURL記録に失敗しました", {
        articleId: tweet.article.id,
        postUrl: tweet.url,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
