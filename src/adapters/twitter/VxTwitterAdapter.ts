import type { Tweet } from "#/core/models/Tweet.js";
import logger from "#/utils/logger.js";
import { type VxTwitterApi, VxTwitterServerError } from "#/vxtwitter/api.js";

import type { ITweetTranslationAdapter, ITwitterAdapter } from "./TweetFetcher.js";
import { isSameLanguage, isVxTranslationLanguage } from "./vxTranslationLang.js";
import { vxToTweet } from "./vxTweetMapper.js";

/** ポストの URL を VxTwitter API の URL に変える */
const toApiUrl = (url: string): string => url.replace(/\/(x|twitter)/, "/api.vxtwitter");

/**
 * 頼んだ言語の翻訳だけを残す（引用元も含む）
 *
 * 非対応の言語を頼むと、VxTwitter は別の言語（英語など）の翻訳を返すことがある。
 */
const keepRequestedTranslation = (tweet: Tweet, lang: string | undefined): Tweet => {
  const matches = tweet.translation && lang !== undefined && isSameLanguage(tweet.translation.targetLang, lang);
  return {
    ...tweet,
    translation: matches ? tweet.translation : undefined,
    quote: tweet.quote && keepRequestedTranslation(tweet.quote, lang),
  };
};

/**
 * VxTwitter API アダプター
 */
export class VxTwitterAdapter implements ITwitterAdapter, ITweetTranslationAdapter {
  constructor(private readonly api: VxTwitterApi) {}

  async fetchTweet(url: string): Promise<Tweet | undefined> {
    try {
      const data = await this.api.getPostInformation(toApiUrl(url));
      return data && vxToTweet(data);
    } catch (error) {
      // 5xxエラーの場合は上位でフォールバック処理させるため再スロー
      if (error instanceof VxTwitterServerError) {
        logger.warn("VxTwitterAdapter: Server error, will try fallback", { status: error.status });
        throw error;
      }
      logger.error("VxTwitterAdapter: Failed to fetch tweet", {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * 翻訳付きでツイートを取得する
   *
   * 翻訳は FxTwitter へフォールバックしない。FxTwitter は翻訳先によって、
   * DeepL のエラー文を翻訳として返すことがあるため（2026-11 時点）。
   * そのため 5xx も上位へ投げずにここで握る。
   */
  async fetchTranslatedTweet(url: string, lang: string): Promise<Tweet | undefined> {
    // 言語コードは URL のパスに入るため、一覧に無いものは渡さない
    const requested = isVxTranslationLanguage(lang) ? lang : undefined;

    try {
      const data = await this.api.getPostInformation(toApiUrl(url), requested);
      return data && keepRequestedTranslation(vxToTweet(data), requested);
    } catch (error) {
      logger.warn("VxTwitterAdapter: Failed to fetch translated tweet", {
        lang,
        status: error instanceof VxTwitterServerError ? error.status : undefined,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}
