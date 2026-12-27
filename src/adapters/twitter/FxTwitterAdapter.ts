import type { Tweet } from "#/core/models/Tweet.js";
import type { FxTwitterApi } from "#/fxtwitter/api.js";
import logger from "#/utils/logger.js";

import { discriminatorOf, fxToTweet, isTombstone, isTwitterStatus } from "./fxTweetMapper.js";
import type { ITwitterAdapter } from "./TweetFetcher.js";

/** ポストの URL を FxTwitter API の URL に変える */
const toApiUrl = (url: string): string => url.replace(/\/(x|twitter)/, "/api.fxtwitter");

/**
 * FxTwitter API アダプター
 */
export class FxTwitterAdapter implements ITwitterAdapter {
  constructor(private readonly api: FxTwitterApi) {}

  async fetchTweet(url: string): Promise<Tweet | undefined> {
    try {
      const response = await this.api.getPostInformation(toApiUrl(url));
      const status = response?.status;
      if (!status) {
        return undefined;
      }

      if (isTombstone(status)) {
        logger.debug("FxTwitterAdapter: Post unavailable (tombstone)", { url });
        return undefined;
      }

      if (!isTwitterStatus(status)) {
        // 現行エンドポイントは Twitter 専用のため、ここに来るのは想定外
        const candidate = discriminatorOf(status);
        logger.warn("FxTwitterAdapter: Non-Twitter status received", {
          url,
          type: candidate?.type,
          provider: candidate?.provider,
        });
        return undefined;
      }

      return fxToTweet(status);
    } catch (error) {
      logger.error("FxTwitterAdapter: Failed to fetch tweet", {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}
