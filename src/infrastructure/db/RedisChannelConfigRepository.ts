import type { ConfigResult, GuildConfig, IChannelConfigRepository } from "@rx-twitter/shared";

import type { AppRedisClient } from "#/infrastructure/db/redisClient.js";
import logger from "#/utils/logger.js";

/**
 * LRUキャッシュエントリ
 */
interface CacheEntry {
  config: GuildConfig;
  cachedAt: number;
  version: number;
}

/**
 * P0対応: RedisChannelConfigRepository実装
 * LRUキャッシュ + Redis永続ストレージ + Pub/Sub更新通知
 */
export class RedisChannelConfigRepository implements Pick<IChannelConfigRepository, "getConfig"> {
  private readonly cache: Map<string, CacheEntry> = new Map();
  private readonly maxCacheSize: number = 1000;
  private readonly revalidateIntervalMs: number = 5 * 60 * 1000; // 5分
  private readonly degradedModeCheckIntervalMs: number = 30 * 1000; // 30秒
  private subscriber: AppRedisClient | null = null;
  /** 最初の購読が済んだか。以後の再購読は node-redis が行う */
  private hasSubscribed: boolean = false;
  private degradedModeTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly redis: AppRedisClient,
    private readonly now: () => number = () => Date.now()
  ) {}

  /**
   * P0: 起動時ヘルスチェック
   */
  async performHealthCheck(): Promise<boolean> {
    try {
      const pong = await this.redis.ping();
      if (pong !== "PONG") {
        logger.error("[ConfigRepo] Health check failed: unexpected PING response");
        return false;
      }

      // スキーマバージョンの確認
      const schemaVersion = await this.redis.get("app:config:schema_version");
      if (!schemaVersion) {
        logger.warn("[ConfigRepo] Schema version not found, may need reseed");
      }

      logger.info("[ConfigRepo] Health check passed");
      return true;
    } catch (err) {
      logger.error("[ConfigRepo] Health check failed:", err);
      return false;
    }
  }

  /**
   * 設定の更新通知を購読する。購読が成立するか、失敗が決まるまで待つ
   *
   * 失敗しても例外は投げず、劣化モード（定期的な再検証）で動作を続ける。
   */
  async start(): Promise<void> {
    // Pub/Sub 専用の接続
    const subscriber = this.redis.duplicate();
    this.subscriber = subscriber;
    this.startDegradedModeMonitoring();

    subscriber.on("error", (err) => {
      logger.error("[ConfigRepo] Subscriber error:", err);
    });
    // node-redis は再接続すると、購読をやり直してから ready を出す
    subscriber.on("ready", () => {
      if (!this.hasSubscribed) return;
      // 切断中の更新通知は届かないため、キャッシュが古い可能性がある
      this.cache.clear();
      logger.info("[ConfigRepo] Pub/Sub subscriber reconnected, cache cleared");
    });

    try {
      await subscriber.connect();
      await subscriber.subscribe("config:update", (message) => {
        this.handleConfigUpdate(message);
      });
    } catch (err) {
      // 待っている間に shutdown() が接続を閉じた場合は、失敗ではない
      if (this.subscriber !== subscriber) return;
      logger.error("[ConfigRepo] Failed to initialize subscriber:", err);
      return;
    }

    if (this.subscriber !== subscriber) return;
    this.hasSubscribed = true;
    logger.info("[ConfigRepo] Pub/Sub subscriber initialized");
  }

  /** 更新通知を受け取れる状態か */
  private isSubscribed(): boolean {
    return this.hasSubscribed && this.subscriber?.isReady === true;
  }

  /**
   * P0: 劣化モード監視（Pub/Sub切断時の代替手段）
   */
  private startDegradedModeMonitoring(): void {
    this.degradedModeTimer = setInterval(async () => {
      if (this.isSubscribed()) {
        // Pub/Sub正常時はスキップ
        return;
      }

      // P0: Pub/Sub未接続時は30秒ごとにRedisを確認
      logger.warn("[ConfigRepo] Running in degraded mode (Pub/Sub unavailable)");

      // 全キャッシュエントリのバージョンを再検証
      for (const [guildId] of this.cache) {
        try {
          await this.revalidateConfig(guildId);
        } catch (err) {
          logger.error(`[ConfigRepo] Failed to revalidate ${guildId} in degraded mode:`, err);
        }
      }
    }, this.degradedModeCheckIntervalMs);
  }

  /**
   * 設定更新通知を処理
   */
  private handleConfigUpdate(message: string): void {
    try {
      const update = JSON.parse(message) as { guildId: string; version: number };
      logger.info(`[ConfigRepo] Received config update for guild ${update.guildId}, version ${update.version}`);

      // キャッシュを無効化
      this.cache.delete(update.guildId);
    } catch (err) {
      logger.error("[ConfigRepo] Failed to parse config update message:", err);
    }
  }

  /**
   * P0: fetchFromRedis で error を明示的に返す
   */
  private async fetchFromRedis(guildId: string): Promise<ConfigResult> {
    try {
      const key = `app:guild:${guildId}:config`;
      const data = await this.redis.get(key);

      if (!data) {
        return { kind: "not_found" };
      }

      try {
        const config = JSON.parse(data) as GuildConfig;
        return { kind: "found", data: config };
      } catch (parseErr) {
        // P2: JSON_PARSE_ERROR
        logger.error(`[ConfigRepo] JSON parse error for guild ${guildId}:`, parseErr);
        return {
          kind: "error",
          error: new Error(`JSON_PARSE_ERROR: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`),
        };
      }
    } catch (err) {
      // P2: REDIS_CONNECTION_ERROR
      logger.error(`[ConfigRepo] Redis connection error for guild ${guildId}:`, err);
      return {
        kind: "error",
        error: new Error(`REDIS_CONNECTION_ERROR: ${err instanceof Error ? err.message : String(err)}`),
      };
    }
  }

  /**
   * バージョンベースの再検証
   */
  private async revalidateConfig(guildId: string): Promise<void> {
    const cached = this.cache.get(guildId);
    if (!cached) {
      return;
    }

    const now = this.now();
    if (now - cached.cachedAt < this.revalidateIntervalMs) {
      // まだ再検証不要
      return;
    }

    const result = await this.fetchFromRedis(guildId);
    if (result.kind === "found") {
      if (result.data.version !== cached.version) {
        // バージョンが変更されているのでキャッシュ更新
        logger.info(`[ConfigRepo] Config updated for guild ${guildId}: v${cached.version} -> v${result.data.version}`);
        this.cache.set(guildId, {
          config: result.data,
          cachedAt: now,
          version: result.data.version,
        });
      } else {
        // バージョン一致、cachedAtのみ更新
        cached.cachedAt = now;
      }
    } else if (result.kind === "not_found") {
      // Redisから削除されている
      this.cache.delete(guildId);
      logger.warn(`[ConfigRepo] Config not found in Redis for guild ${guildId}, cache cleared`);
    }
  }

  /**
   * LRUキャッシュの容量管理
   */
  private evictLRU(): void {
    if (this.cache.size <= this.maxCacheSize) {
      return;
    }

    // 最も古いエントリを削除
    let oldestKey: string | null = null;
    let oldestTime = this.now();

    for (const [key, entry] of this.cache.entries()) {
      if (entry.cachedAt < oldestTime) {
        oldestTime = entry.cachedAt;
        oldestKey = key;
      }
    }

    if (oldestKey) {
      this.cache.delete(oldestKey);
      logger.debug(`[ConfigRepo] Evicted LRU entry: ${oldestKey}`);
    }
  }

  /**
   * ギルド設定を取得
   */
  async getConfig(guildId: string): Promise<ConfigResult> {
    // キャッシュチェック
    const cached = this.cache.get(guildId);
    if (cached) {
      // 再検証が必要か確認（非同期で実行）
      this.revalidateConfig(guildId).catch((err) => {
        logger.error(`[ConfigRepo] Failed to revalidate ${guildId}:`, err);
      });

      return { kind: "found", data: cached.config };
    }

    // Redisから取得
    const result = await this.fetchFromRedis(guildId);

    if (result.kind === "found") {
      // キャッシュに追加
      this.evictLRU();
      this.cache.set(guildId, {
        config: result.data,
        cachedAt: this.now(),
        version: result.data.version,
      });
    }

    return result;
  }

  /**
   * P0: guildDelete で config を削除しない
   * （再参加時の全許可防止）
   */
  async handleGuildDelete(guildId: string): Promise<void> {
    // キャッシュのみ削除、Redisには残す
    this.cache.delete(guildId);
    logger.info(`[ConfigRepo] Guild ${guildId} left, cache cleared but config preserved`);
  }

  /**
   * 購読をやめ、タイマーと接続を片付ける。start() の途中でも呼べる
   */
  async shutdown(): Promise<void> {
    if (this.degradedModeTimer) {
      clearInterval(this.degradedModeTimer);
      this.degradedModeTimer = null;
    }

    const subscriber = this.subscriber;
    const wasSubscribed = this.isSubscribed();
    this.subscriber = null;
    this.hasSubscribed = false;

    if (subscriber && wasSubscribed) {
      await subscriber.unsubscribe();
      await subscriber.quit();
    } else if (subscriber) {
      // 接続や購読の途中、または切断中は応答を待てないため、すぐに閉じる
      subscriber.destroy();
    }

    this.cache.clear();
    logger.info("[ConfigRepo] Shutdown completed");
  }
}
