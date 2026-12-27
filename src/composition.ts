import { DASHBOARD_VERSION_KEY } from "@rx-twitter/shared";
import type { Client } from "discord.js";

import { AnnouncementDelivery } from "#/adapters/discord/AnnouncementDelivery.js";
import { ComponentsV2Builder } from "#/adapters/discord/ComponentsV2Builder.js";
import { DiscordAnnouncementSender } from "#/adapters/discord/DiscordAnnouncementSender.js";
import { DiscordEmbedBuilder } from "#/adapters/discord/EmbedBuilder.js";
import { GuildHandler } from "#/adapters/discord/GuildHandler.js";
import { MessageDeleteHandler } from "#/adapters/discord/MessageDeleteHandler.js";
import { MessageHandler } from "#/adapters/discord/MessageHandler.js";
import { OwnerCommandHandler } from "#/adapters/discord/OwnerCommandHandler.js";
import { PresenceUpdater } from "#/adapters/discord/PresenceUpdater.js";
import { SpoilerReply } from "#/adapters/discord/SpoilerReply.js";
import { TranslationInteractionHandler } from "#/adapters/discord/TranslationInteractionHandler.js";
import { TweetReplySender } from "#/adapters/discord/TweetReplySender.js";
import { VideoAttachments } from "#/adapters/discord/VideoAttachments.js";
import { FxTwitterAdapter } from "#/adapters/twitter/FxTwitterAdapter.js";
import { TwitterAdapter } from "#/adapters/twitter/TwitterAdapter.js";
import { VxTwitterAdapter } from "#/adapters/twitter/VxTwitterAdapter.js";
import { AnnouncementService } from "#/core/services/AnnouncementService.js";
import { ArticlePostService } from "#/core/services/ArticlePostService.js";
import { BanService } from "#/core/services/BanService.js";
import { ChannelConfigService, type FallbackPolicies } from "#/core/services/ChannelConfigService.js";
import { MediaHandler } from "#/core/services/MediaHandler.js";
import { TweetProcessor } from "#/core/services/TweetProcessor.js";
import { FxTwitterApi } from "#/fxtwitter/api.js";
import { RedisAnnouncementRepository } from "#/infrastructure/db/RedisAnnouncementRepository.js";
import { RedisArticlePostRepository } from "#/infrastructure/db/RedisArticlePostRepository.js";
import { RedisBanRepository } from "#/infrastructure/db/RedisBanRepository.js";
import { RedisChannelConfigRepository } from "#/infrastructure/db/RedisChannelConfigRepository.js";
import type { AppRedisClient } from "#/infrastructure/db/redisClient.js";
import { RedisGuildRepository } from "#/infrastructure/db/RedisGuildRepository.js";
import { RedisReplyLogger } from "#/infrastructure/db/RedisReplyLogger.js";
import { FileManager } from "#/infrastructure/filesystem/FileManager.js";
import { HttpClient } from "#/infrastructure/http/HttpClient.js";
import { VideoDownloader } from "#/infrastructure/http/VideoDownloader.js";
import { AnnouncementStreamConsumer } from "#/infrastructure/stream/AnnouncementStreamConsumer.js";
import { VxTwitterApi } from "#/vxtwitter/api.js";

/** 起動処理やテストが用意して渡すもの */
export interface AppDependencies {
  redis: AppRedisClient;
  client: Client;
  /** Bot の版。ステータスに表示する */
  version: string;
  ownerUserId: string;
  fallbackPolicies: FallbackPolicies;
  replyLogTtlSeconds: number;
  /** 動画を一時的に置くディレクトリ */
  tmpDir: string;
  /** 運用側が設定した添付上限のキャップ。未指定なら guild のブーストレベルのみで決まる */
  mediaSizeCap?: number;
}

/**
 * ツイート取得の依存を組み立てる（VxTwitter が優先、FxTwitter がフォールバック）
 *
 * 翻訳は VxTwitter だけで取る（FxTwitter へはフォールバックしない。ADR 0009）
 */
export const createTwitterAdapters = () => {
  const vxAdapter = new VxTwitterAdapter(new VxTwitterApi());
  const fxAdapter = new FxTwitterAdapter(new FxTwitterApi());
  return {
    twitterAdapter: new TwitterAdapter(vxAdapter, fxAdapter),
    translationAdapter: vxAdapter,
  };
};

/**
 * Bot の依存関係を組み立てる（Composition Root）
 *
 * 組み立てるだけで、接続もイベントの登録も行わない。E2E テストも同じ関数を使い、
 * 本番と同じ配線を検証する。
 */
export const createApp = (deps: AppDependencies) => {
  const { redis, client, ownerUserId } = deps;

  const replyLogger = new RedisReplyLogger(redis, deps.replyLogTtlSeconds);
  const channelConfigRepository = new RedisChannelConfigRepository(redis);
  const announcementRepository = new RedisAnnouncementRepository(redis);

  const channelConfigService = new ChannelConfigService(channelConfigRepository, deps.fallbackPolicies);
  const banService = new BanService(new RedisBanRepository(redis));
  const articlePostService = new ArticlePostService(new RedisArticlePostRepository(redis));
  const announcementService = new AnnouncementService(new DiscordAnnouncementSender(client), announcementRepository);

  const announcementDelivery = new AnnouncementDelivery(
    client,
    banService,
    channelConfigService,
    announcementService,
    ownerUserId
  );
  const guildHandler = new GuildHandler(new RedisGuildRepository(redis), banService, channelConfigRepository);

  const { twitterAdapter, translationAdapter } = createTwitterAdapters();

  const mediaHandler = new MediaHandler(new HttpClient());
  const videoAttachments = new VideoAttachments(
    mediaHandler,
    new FileManager(),
    new VideoDownloader(),
    deps.tmpDir,
    deps.mediaSizeCap
  );
  const messageHandler = new MessageHandler({
    processor: new TweetProcessor(),
    twitterAdapter,
    replySender: new TweetReplySender({
      replyLogger,
      channelConfigService,
      embedBuilder: new DiscordEmbedBuilder(),
      componentsV2Builder: new ComponentsV2Builder(),
      mediaHandler,
      videoAttachments,
      spoilerReply: new SpoilerReply(videoAttachments),
    }),
    channelConfigService,
    banService,
    articlePostService,
    guildHandler,
  });

  return {
    announcementConsumer: new AnnouncementStreamConsumer(
      redis,
      (announcement) => announcementDelivery.deliver(announcement),
      announcementRepository,
      { onDeadLetter: (info) => announcementDelivery.notifyDeadLetter(info) }
    ),
    channelConfigRepository,
    guildHandler,
    messageDeleteHandler: new MessageDeleteHandler(client, replyLogger),
    messageHandler,
    ownerCommandHandler: new OwnerCommandHandler(ownerUserId, banService, client, channelConfigService),
    presence: new PresenceUpdater(client, deps.version, () => redis.get(DASHBOARD_VERSION_KEY)),
    translationInteractionHandler: new TranslationInteractionHandler(translationAdapter),
  };
};
