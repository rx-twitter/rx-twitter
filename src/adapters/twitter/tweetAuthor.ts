import type { TweetAuthor } from "#/core/models/Tweet.js";

/** 投稿者の表示名とリンクを組み立てる */
export const createTweetAuthor = (screenName: string, name: string, iconUrl: string): TweetAuthor => ({
  id: screenName,
  name: `${name}(@${screenName})`,
  url: `https://x.com/${screenName}`,
  iconUrl,
});
