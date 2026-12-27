import fs from "node:fs";
import path from "node:path";

import { Client, GatewayIntentBits, Partials } from "discord.js";

import { createApp } from "#/composition.js";
import { connectRedis, createRedisClient } from "#/infrastructure/db/redisClient.js";
import { HealthServer } from "#/infrastructure/http/HealthServer.js";
import logger from "#/utils/logger.js";

import config, { ROOT_DIR } from "./config/config.js";
import { loadEnv } from "./config/env.js";

const PRESENCE_UPDATE_INTERVAL_MS = 5 * 60 * 1000;
const CHANNELS_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
const version: string = packageJson.version;
logger.info(`Version: ${version}`);

const env = loadEnv(process.env);
logger.info(`Application started in ${env.mode} mode`);
logger.info(`Owner user ID: ${env.ownerUserId}`);

// 既定は allow のため、deny を明示した運用者が設定の反映を確認できるよう起動時に出力する
logger.info(
  `[ChannelConfig] Fallback policy: REDIS_DOWN=${env.fallbackPolicies.redisDown}, CONFIG_NOT_FOUND=${env.fallbackPolicies.configNotFound}`
);

// === 組み立て ===
const redis = createRedisClient(env.redisUrl);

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

const app = createApp({
  redis,
  client,
  version,
  ownerUserId: env.ownerUserId,
  fallbackPolicies: env.fallbackPolicies,
  replyLogTtlSeconds: env.replyLogTtlSeconds,
  tmpDir: path.join(path.dirname(ROOT_DIR), "tmp"),
  mediaSizeCap: config.MEDIA_MAX_FILE_SIZE,
});

const healthServer = new HealthServer(
  {
    isRedisReady: () => redis.isReady,
    isDiscordReady: () => client.isReady(),
    isAnnouncementConsumerHealthy: () => app.announcementConsumer.getStatus().healthy,
  },
  env.healthPort,
  version
);

// === イベントの登録 ===
client.on("clientReady", async (readyClient) => {
  logger.info(`Logged in as ${readyClient.user.tag}`);

  if (!(await app.channelConfigRepository.performHealthCheck())) {
    // 劣化モードで続行する（完全には止めない）
    logger.error("[Bot] Channel config health check failed!");
  }

  // 配信先のギルドが揃う ready の後に始める。失敗しても、お知らせ以外の機能は動かす
  try {
    await app.announcementConsumer.start();
  } catch (err) {
    logger.error("[Bot] Failed to start announcement consumer (announcements disabled):", err);
  }

  for (const guild of client.guilds.cache.values()) {
    await app.guildHandler.register(guild);
  }

  if (env.orphanCleanupEnabled) {
    await app.guildHandler.cleanupOrphans(client.guilds.cache.keys());
  } else {
    logger.info("[Bot] Orphan cleanup is disabled (set ENABLE_ORPHAN_CLEANUP=true to enable)");
  }

  await app.presence.update();
  setInterval(() => void app.presence.update(), PRESENCE_UPDATE_INTERVAL_MS);
  setInterval(() => void app.guildHandler.refreshAll(client.guilds.cache.values()), CHANNELS_REFRESH_INTERVAL_MS);
});

client.on("messageCreate", async (message) => {
  // オーナーからの DM は管理コマンドとして扱い、URL の展開はしない
  if (await app.ownerCommandHandler.handleMessage(message)) return;

  try {
    await app.messageHandler.handleMessage(client, message);
  } catch (err) {
    logger.error("Error handling message:", err);
  }
});

// 翻訳ボタンの集約ハンドラ。起動時に1回だけ登録する（ADR 0009）。
// スポイラーボタンはメッセージ単位の collector で待ち受けるため、ここでは扱わない（ADR 0004）。
client.on("interactionCreate", async (interaction) => {
  try {
    await app.translationInteractionHandler.handle(interaction);
  } catch (err) {
    logger.error("Error handling interaction:", err);
  }
});

client.on("messageDelete", (message) => app.messageDeleteHandler.handle(message.id));
client.on("guildCreate", (guild) => app.guildHandler.register(guild));
client.on("guildDelete", (guild) => app.guildHandler.unregister(guild.id));

// === 起動と終了 ===
const start = async (): Promise<void> => {
  await connectRedis(redis);
  await app.channelConfigRepository.start();
  await healthServer.start();
  await client.login(env.token);
};

const shutdown = async (signal: string): Promise<void> => {
  logger.info(`[Bot] Received ${signal}, shutting down gracefully...`);
  try {
    await healthServer.stop();
    await app.announcementConsumer.shutdown();
    await app.channelConfigRepository.shutdown();
    await redis.quit();
    client.destroy();

    logger.info("[Bot] Graceful shutdown completed");
    process.exit(0);
  } catch (err) {
    logger.error("[Bot] Error during shutdown:", err);
    process.exit(1);
  }
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await start();
