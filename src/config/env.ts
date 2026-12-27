import type { FallbackPolicies } from "#/core/services/ChannelConfigService.js";
import logger from "#/utils/logger.js";

import { resolveFallbackPolicies } from "./fallbackPolicy.js";

const DEFAULT_REDIS_URL = "redis://localhost:6379";
const DEFAULT_REPLY_LOG_TTL_SECONDS = 60 * 60 * 24;
const DEFAULT_HEALTH_PORT = 9090;

export type ApplicationMode = "production" | "development";

/** 起動時に環境変数から決まる値 */
export interface AppEnv {
  mode: ApplicationMode;
  /** Discord Bot のトークン */
  token: string;
  /** Bot 管理コマンドを使える Discord ユーザー ID */
  ownerUserId: string;
  redisUrl: string;
  /** 元メッセージと返信の対応を保持する秒数 */
  replyLogTtlSeconds: number;
  healthPort: number;
  /** 起動時に、参加していないギルドの設定を消すか */
  orphanCleanupEnabled: boolean;
  fallbackPolicies: FallbackPolicies;
}

/**
 * 環境変数を読み取る。必須の値が無ければ例外を投げ、起動を止める。
 *
 * ログと config.yml の設定は、起動処理より先に要るため config.ts と logger.ts で読む。
 */
export const loadEnv = (env: NodeJS.ProcessEnv): AppEnv => {
  const mode: ApplicationMode = env.NODE_ENV === "develop" ? "development" : "production";

  const token = mode === "production" ? env.PRODUCTION_TOKEN : env.DEVELOP_TOKEN;
  if (token === undefined) {
    throw new Error(`Failed load discord token. Mode: ${mode}`);
  }

  const ownerUserId = env.OWNER_USER_ID;
  if (!ownerUserId) {
    throw new Error("OWNER_USER_ID environment variable is not set");
  }

  if (!env.REDIS_URL) {
    logger.warn("REDIS_URL is not set, using default localhost");
  }

  return {
    mode,
    token,
    ownerUserId,
    redisUrl: env.REDIS_URL || DEFAULT_REDIS_URL,
    replyLogTtlSeconds: env.REDIS_TTL ? parseInt(env.REDIS_TTL, 10) : DEFAULT_REPLY_LOG_TTL_SECONDS,
    healthPort: Number(env.HEALTH_PORT) || DEFAULT_HEALTH_PORT,
    orphanCleanupEnabled: env.ENABLE_ORPHAN_CLEANUP === "true",
    fallbackPolicies: resolveFallbackPolicies(env),
  };
};
