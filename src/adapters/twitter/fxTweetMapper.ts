import type { Tweet, TweetArticle, TweetMedia, TweetPoll } from "#/core/models/Tweet.js";
import type { APITwitterStatus, SocialThreadOutput } from "#/fxtwitter/generated/model/index.js";

import { createTweetAuthor } from "./tweetAuthor.js";

type FxStatus = SocialThreadOutput["status"];

/** status 系のレスポンスに共通して存在する判別用フィールド */
interface StatusDiscriminator {
  type?: unknown;
  provider?: unknown;
}

/** FxTwitter の status を Tweet に変換する。引用は 1 階層まで */
export const fxToTweet = (data: APITwitterStatus): Tweet =>
  toTweet(data, data.quote && isTwitterStatus(data.quote) ? toTweet(data.quote) : undefined);

/** 判別に使うフィールドを取り出す */
export const discriminatorOf = (status: FxStatus): StatusDiscriminator | undefined =>
  status && typeof status === "object" ? (status as StatusDiscriminator) : undefined;

/**
 * 投稿が取得できないことを示す tombstone かどうか
 * 削除・非公開・凍結などで発生する。日常的な事象として扱う。
 */
export const isTombstone = (status: FxStatus): boolean => discriminatorOf(status)?.type === "tombstone";

/**
 * Twitter の status かどうか
 *
 * 判別子 type は Bluesky / Mastodon / Instagram / Threads の status でも "status" を取るため、
 * type だけでは Twitter を特定できない。provider まで確認する。
 *
 * なお他プラットフォームの provider はスキーマ上 string 型のため、TypeScript は
 * この比較で union を絞り込めない。実行時の正しさと、型述語が事実と一致することを担保する。
 */
export const isTwitterStatus = (status: FxStatus): status is APITwitterStatus => {
  const candidate = discriminatorOf(status);
  return candidate?.type === "status" && candidate.provider === "twitter";
};

const toTweet = (data: APITwitterStatus, quote?: Tweet): Tweet => ({
  url: data.url,
  author: createTweetAuthor(data.author.screen_name, data.author.name, data.author.avatar_url ?? ""),
  text: data.text,
  metrics: { replies: data.replies, likes: data.likes, retweets: data.reposts },
  media: toMedia(data.media),
  article: toArticle(data.article),
  poll: toPoll(data.poll),
  quote,
  timestamp: new Date(data.created_at),
});

/** media.all を優先し、無ければ photos と videos から組み立てる */
const toMedia = (data: APITwitterStatus["media"]): TweetMedia[] => {
  if (data?.all) {
    return data.all.map((item) => ({
      url: item.url,
      thumbnailUrl: ("thumbnail_url" in item && item.thumbnail_url) || item.url,
      type: item.type === "video" || item.type === "gif" ? "video" : "photo",
    }));
  }

  const photos = (data?.photos ?? []).map(({ url }): TweetMedia => ({ url, thumbnailUrl: url, type: "photo" }));
  const videos = (data?.videos ?? []).map(({ url, thumbnail_url }): TweetMedia => ({
    url,
    thumbnailUrl: thumbnail_url || url,
    type: "video",
  }));
  return [...photos, ...videos];
};

const toPoll = (data: APITwitterStatus["poll"]): TweetPoll | undefined => {
  if (!data || data.choices.length === 0) return undefined;

  return {
    options: data.choices.map(({ label, count, percentage }) => ({ label, votes: count, percentage })),
  };
};

const toArticle = (data: APITwitterStatus["article"]): TweetArticle | undefined => {
  if (!data) return undefined;

  const cover = data.cover_media.media_info;
  return {
    id: data.id,
    title: data.title,
    previewText: data.preview_text,
    imageUrl: cover.__typename === "ApiImage" ? cover.original_img_url : cover.media_url_https,
  };
};
