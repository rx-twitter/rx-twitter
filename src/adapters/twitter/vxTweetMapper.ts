import type { Tweet, TweetArticle, TweetMedia, TweetPoll, TweetTranslation } from "#/core/models/Tweet.js";
import { extractArticleId } from "#/core/services/TweetProcessor.js";
import type { VxTwitter } from "#/vxtwitter/vxtwitter.js";

import { createTweetAuthor } from "./tweetAuthor.js";

/** VxTwitter の応答を Tweet に変換する。引用は 1 階層まで */
export const vxToTweet = (data: VxTwitter): Tweet => toTweet(data, data.qrt ? toTweet(data.qrt) : undefined);

const toTweet = (data: VxTwitter, quote?: Tweet): Tweet => ({
  url: data.tweetURL,
  author: createTweetAuthor(data.user_screen_name, data.user_name, data.user_profile_image_url),
  text: data.text,
  metrics: { replies: data.replies, likes: data.likes, retweets: data.retweets },
  media: toMedia(data),
  article: toArticle(data.article, data.text),
  poll: toPoll(data.pollData),
  quote,
  timestamp: new Date(data.date),
  lang: data.lang ?? undefined,
  translation: toTranslation(data.translation),
});

/** media_extended を優先し、無ければ URL だけの mediaURLs から組み立てる */
const toMedia = (data: VxTwitter): TweetMedia[] => {
  if (data.media_extended && data.media_extended.length > 0) {
    return data.media_extended.map((media) => ({
      url: media.url,
      thumbnailUrl: media.thumbnail_url || media.url,
      type: media.type === "image" ? "photo" : "video",
    }));
  }

  return (data.mediaURLs ?? []).map((url) => ({
    url,
    thumbnailUrl: url,
    type: url.endsWith(".mp4") ? "video" : "photo",
  }));
};

const toPoll = (data: VxTwitter["pollData"]): TweetPoll | undefined => {
  const options = (data?.options ?? []).flatMap(({ name, votes, percent }) =>
    name === undefined || votes === undefined || percent === undefined
      ? []
      : [{ label: name, votes, percentage: percent }]
  );
  return options.length > 0 ? { options } : undefined;
};

const toArticle = (data: VxTwitter["article"], text: string): TweetArticle | undefined => {
  if (!data?.title || !data.preview_text) return undefined;

  return {
    id: extractArticleId(text),
    title: data.title,
    previewText: data.preview_text,
    imageUrl: data.image ?? undefined,
  };
};

const toTranslation = (data: VxTwitter["translation"]): TweetTranslation | undefined => {
  if (!data?.text || !data.source_language || !data.destination_language) return undefined;

  return {
    text: data.text,
    sourceLang: data.source_language.toLowerCase(),
    targetLang: data.destination_language.toLowerCase(),
  };
};
