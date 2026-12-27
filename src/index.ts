import fs from "node:fs";
import path from "node:path";

import type { Announcement } from "@rx-twitter/shared";
import { DASHBOARD_VERSION_FALLBACK, DASHBOARD_VERSION_KEY } from "@rx-twitter/shared";
import { Client, GatewayIntentBits, Message, Partials, ChannelType } from "discord.js";

import { createApp } from "#/composition.js";
import type { GuildDeliveryTarget } from "#/core/models/Announcement.js";
import { connectRedis, createRedisClient } from "#/infrastructure/db/redisClient.js";
import { HealthServer } from "#/infrastructure/http/HealthServer.js";
import type { HealthCheckDependencies } from "#/infrastructure/http/HealthServer.js";
import { AnnouncementStreamConsumer } from "#/infrastructure/stream/AnnouncementStreamConsumer.js";
import { cleanupOrphanedConfigs } from "#/utils/cleanupOrphanedConfigs.js";
import logger from "#/utils/logger.js";

import config, { ROOT_DIR } from "./config/config.js";
import { loadEnv } from "./config/env.js";

const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
const version = packageJson.version;
logger.info(`Version: ${version}`);

const env = loadEnv(process.env);
const { fallbackPolicies } = env;
logger.info(`Application started in ${env.mode} mode`);
logger.info(`Owner user ID: ${env.ownerUserId}`);

// 既定は allow のため、deny を明示した運用者が設定の反映を確認できるよう起動時に出力する
logger.info(
  `[ChannelConfig] Fallback policy: REDIS_DOWN=${fallbackPolicies.redisDown}, CONFIG_NOT_FOUND=${fallbackPolicies.configNotFound}`
);

// === Health Server ===
let healthServer: HealthServer | undefined;

const redis = createRedisClient(env.redisUrl);

// === Create discord bot client ===
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageTyping,
  ],
  partials: [Partials.Message, Partials.Channel],
});

const {
  messageHandler,
  ownerCommandHandler,
  translationInteractionHandler,
  announcementRepository,
  announcementService,
  banService,
  channelConfigRepository,
  channelConfigService,
  replyLogger,
} = createApp({
  redis,
  client,
  ownerUserId: env.ownerUserId,
  fallbackPolicies,
  replyLogTtlSeconds: env.replyLogTtlSeconds,
  tmpDir: path.join(path.dirname(ROOT_DIR), "tmp"),
  mediaSizeCap: config.MEDIA_MAX_FILE_SIZE,
});

/**
 * お知らせを全参加サーバーへ配信する（BAN 済みサーバーは除外）
 */
async function handleAnnouncement(announcement: Announcement): Promise<void> {
  const targets: GuildDeliveryTarget[] = [];
  for (const [guildId, guild] of client.guilds.cache) {
    if (await banService.isGuildBanned(guildId)) {
      continue;
    }
    const target = await channelConfigService.getAnnounceTarget(guildId);
    targets.push({ guildId, ownerId: guild.ownerId, target });
  }

  const summary = await announcementService.deliver(announcement, targets);
  logger.info("[Bot] Announcement delivery finished", { announcementId: announcement.id, ...summary });

  // 失敗ギルドがある場合は throw し、ストリーム側で再配信させる（未配信ギルドのみ再試行される）
  if (summary.failed > 0) {
    throw new Error(
      `Announcement ${announcement.id} had ${summary.failed} failed deliveries (delivered: ${summary.delivered}, skipped: ${summary.skipped})`
    );
  }

  // 全ギルドへ配信完了。オーナーへ結果を通知（通知失敗は本処理に影響させない）
  try {
    const owner = await client.users.fetch(env.ownerUserId);
    await owner.send(
      `お知らせ「${announcement.title}」を配信しました。\n` +
        `成功: ${summary.delivered} / スキップ: ${summary.skipped}`
    );
  } catch (err) {
    logger.warn("[Bot] Failed to notify owner of announcement result", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

const announcementConsumer = new AnnouncementStreamConsumer(redis, handleAnnouncement, announcementRepository, {
  onDeadLetter: async (info) => {
    // 配信不能・不正なお知らせをオーナーへ通知（通知失敗は本処理に影響させない）
    try {
      const owner = await client.users.fetch(env.ownerUserId);
      const title = info.announcement?.title ? `「${info.announcement.title}」` : `entry ${info.streamEntryId}`;
      await owner.send(
        `お知らせ${title}の配信を打ち切りました（dead-letter）。\n理由: ${info.reason}` +
          (info.attempts ? `\n試行回数: ${info.attempts}` : "")
      );
    } catch (err) {
      logger.warn("[Bot] Failed to notify owner of dead-letter", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
});

// === Event handlers ===
// On ready
client.on("clientReady", async () => {
  if (client.user === null) {
    throw new Error("Failed load client");
  }
  logger.info(`Logged in as ${client.user.tag}`);

  // P0: 起動時ヘルスチェック
  const isHealthy = await channelConfigRepository.performHealthCheck();
  if (!isHealthy) {
    logger.error("[Bot] Channel config health check failed!");
    // 劣化モードで続行（完全停止はしない）
  }

  // お知らせ配信の購読開始（ギルドキャッシュが揃う ready 後に開始する）
  // 起動失敗が Bot 全体を落とさないよう保護する（お知らせ機能のみ劣化）
  try {
    await announcementConsumer.start();
  } catch (err) {
    logger.error("[Bot] Failed to start announcement consumer (announcements disabled):", err);
  }

  // P0: guildCreate - joined フラグとチャンネルキャッシュを設定
  for (const [guildId, guild] of client.guilds.cache) {
    // P0: BAN チェック — BAN されていたら即座に脱退
    if (await banService.isGuildBanned(guildId)) {
      logger.warn(`[Bot] Found banned guild ${guildId} (${guild.name}) during startup, leaving immediately`);
      try {
        await guild.leave();
      } catch (leaveErr) {
        logger.error(`[Bot] Failed to leave banned guild ${guildId} during startup:`, leaveErr);
      }
      continue;
    }

    try {
      // joined フラグを設定
      await redis.set(`app:guild:${guildId}:joined`, "1");

      // チャンネル情報を取得してキャッシュ
      const channels = await guild.channels.fetch();
      const textChannels = channels
        .filter((ch) => ch?.type === ChannelType.GuildText)
        .map((ch) => ({
          id: ch!.id,
          name: ch!.name,
        }));

      await redis.setEx(
        `app:guild:${guildId}:channels`,
        60 * 60, // 1時間TTL
        JSON.stringify(textChannels)
      );

      logger.info(`[Bot] Initialized guild ${guildId} (${guild.name}), ${textChannels.length} text channels cached`);
    } catch (err) {
      logger.error(`[Bot] Failed to initialize guild ${guildId}:`, err);
    }
  }

  // P2: 孤立した config のクリーンアップ（オプション）
  try {
    await cleanupOrphanedConfigs(client, redis, env.orphanCleanupEnabled);
  } catch (err) {
    logger.error("[Bot] Failed to cleanup orphaned configs:", err);
  }

  await updateStatus();

  // update per 5 min.
  setInterval(() => void updateStatus(), 5 * 60 * 1000);

  // P0: channels定期リフレッシュ（10分ごと）
  setInterval(
    async () => {
      for (const [guildId, guild] of client.guilds.cache) {
        try {
          const channels = await guild.channels.fetch();
          const textChannels = channels
            .filter((ch) => ch?.type === ChannelType.GuildText)
            .map((ch) => ({
              id: ch!.id,
              name: ch!.name,
            }));

          await redis.setEx(
            `app:guild:${guildId}:channels`,
            60 * 60, // 1時間TTL
            JSON.stringify(textChannels)
          );

          logger.debug(`[Bot] Refreshed channels for guild ${guildId}`);
        } catch (err) {
          logger.error(`[Bot] Failed to refresh channels for guild ${guildId}:`, err);
        }
      }
    },
    10 * 60 * 1000
  ); // 10分ごと
});

// On Message Create
client.on("messageCreate", async (m: Message) => {
  // Owner DM コマンドのルーティング
  const isOwnerCommand = await ownerCommandHandler.handleMessage(m);
  if (isOwnerCommand) return; // Owner コマンドはここで完了

  messageHandler.handleMessage(client, m).catch((error) => {
    logger.error("Error handling message:", { error: error.message, stack: error.stack });
  });
});

// On Interaction Create
// 翻訳ボタンの集約ハンドラ。起動時に1回だけ登録する（ADR 0009）。
// スポイラーボタンはメッセージ単位の collector で待ち受けるため、ここでは扱わない（ADR 0004）。
client.on("interactionCreate", (interaction) => {
  translationInteractionHandler.handle(interaction).catch((error) => {
    logger.error("Error handling interaction:", { error: error.message, stack: error.stack });
  });
});

// On Message Delete
client.on("messageDelete", async (m) => {
  const message = m as Message;
  const replyData = await replyLogger.popReply(message.id);
  if (!replyData) return;
  const { replyIds, channelId } = replyData;

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased()) return;

    // 全ての関連メッセージを削除
    for (const replyId of replyIds) {
      try {
        const botMsg = await channel.messages.fetch(replyId);
        if (botMsg) await botMsg.delete();
      } catch (err) {
        logger.error(`Failed to delete message ${replyId}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    await replyLogger.deleteReply(message.id);
  } catch (err) {
    logger.error("Failed to delete message", { error: err instanceof Error ? err.message : String(err) });
  }
});

// P0: guildCreate - Bot が新しいサーバーに参加した時
client.on("guildCreate", async (guild) => {
  // P0: BAN チェック — BAN されていたら即座に脱退
  if (await banService.isGuildBanned(guild.id)) {
    logger.warn(`[Bot] Attempted to join banned guild ${guild.id} (${guild.name}), leaving immediately`);
    try {
      await guild.leave();
    } catch (leaveErr) {
      logger.error(`[Bot] Failed to leave banned guild ${guild.id}:`, leaveErr);
    }
    return;
  }

  try {
    // joined フラグを設定
    await redis.set(`app:guild:${guild.id}:joined`, "1");

    // チャンネル情報を取得してキャッシュ
    const channels = await guild.channels.fetch();
    const textChannels = channels
      .filter((ch) => ch?.type === ChannelType.GuildText)
      .map((ch) => ({
        id: ch!.id,
        name: ch!.name,
      }));

    await redis.setEx(
      `app:guild:${guild.id}:channels`,
      60 * 60, // 1時間TTL
      JSON.stringify(textChannels)
    );

    logger.info(`[Bot] Joined guild ${guild.id} (${guild.name}), ${textChannels.length} text channels cached`);
  } catch (err) {
    logger.error(`[Bot] Failed to handle guildCreate for ${guild.id}:`, err);
  }
});

// P0: guildDelete - Bot がサーバーから退出した時
client.on("guildDelete", async (guild) => {
  try {
    // P0: config は削除しない（再参加時の全許可防止）
    // joined フラグのみ削除
    await redis.del(`app:guild:${guild.id}:joined`);

    // channels キャッシュは削除
    await redis.del(`app:guild:${guild.id}:channels`);

    // Repository側のキャッシュクリア
    await channelConfigRepository.handleGuildDelete(guild.id);

    logger.info(`[Bot] Left guild ${guild.id}, joined flag and channels cache cleared (config preserved)`);
  } catch (err) {
    logger.error(`[Bot] Failed to handle guildDelete for ${guild.id}:`, err);
  }
});

// === Login ===
(async () => {
  await connectRedis(redis);
  await channelConfigRepository.start();

  // ヘルスチェックサーバー起動（Redis 接続後に起動）
  const healthDeps: HealthCheckDependencies = {
    isRedisReady: () => redis.isReady,
    isDiscordReady: () => client.isReady(),
    isAnnouncementConsumerHealthy: () => announcementConsumer.getStatus().healthy,
  };
  healthServer = new HealthServer(healthDeps, env.healthPort, version);
  await healthServer.start();

  await client.login(env.token);
})();

const updateStatus = async () => {
  const serverCount = client.guilds.cache.size;

  let dashboardVersion: string;
  try {
    const value = await redis.get(DASHBOARD_VERSION_KEY);
    dashboardVersion = value ? `v${value}` : DASHBOARD_VERSION_FALLBACK;
  } catch {
    dashboardVersion = DASHBOARD_VERSION_FALLBACK;
  }

  client.user?.setActivity(`v${version}(Dashboard ${dashboardVersion}), 導入サーバー数: ${serverCount}`);
};

// P0: Graceful shutdown
process.on("SIGINT", async () => {
  logger.info("[Bot] Received SIGINT, shutting down gracefully...");
  await shutdown();
});

process.on("SIGTERM", async () => {
  logger.info("[Bot] Received SIGTERM, shutting down gracefully...");
  await shutdown();
});

async function shutdown(): Promise<void> {
  try {
    // ヘルスチェックサーバー停止
    if (healthServer) {
      await healthServer.stop();
    }

    // お知らせ購読のシャットダウン
    await announcementConsumer.shutdown();

    // Channel Config Service のシャットダウン
    await channelConfigRepository.shutdown();

    // Redis 接続のクローズ
    await redis.quit();

    // Discord Client のログアウト
    client.destroy();

    logger.info("[Bot] Graceful shutdown completed");
    process.exit(0);
  } catch (err) {
    logger.error("[Bot] Error during shutdown:", err);
    process.exit(1);
  }
}
