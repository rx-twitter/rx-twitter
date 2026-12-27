import { createClient } from "redis";

import logger from "#/utils/logger.js";

/** Redis クライアントを作る。接続は connectRedis で行う */
export const createRedisClient = (url: string) => {
  const redis = createClient({ url });
  redis.on("error", (err) =>
    logger.error("Redis Client Error", { error: err instanceof Error ? err.message : String(err) })
  );
  return redis;
};

export type AppRedisClient = ReturnType<typeof createRedisClient>;

export const connectRedis = async (redis: AppRedisClient): Promise<void> => {
  try {
    await redis.connect();
    if (!redis.isReady) {
      throw new Error("Redis client is not ready after connection attempt");
    }
    logger.info("Redis client connected");
  } catch (err) {
    logger.error("Redis connection failed", { error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
};

/**
 * 接続を閉じる
 *
 * 切断中の quit は再接続できるまで終わらないため、応答を待たずに閉じる。
 */
export const closeRedis = async (redis: AppRedisClient): Promise<void> => {
  if (redis.isReady) {
    await redis.quit();
  } else {
    redis.destroy();
  }
};
