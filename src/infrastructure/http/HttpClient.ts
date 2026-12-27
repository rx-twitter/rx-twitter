import https from "node:https";

import { IFileSizeChecker } from "#/core/services/MediaHandler.js";
import logger from "#/utils/logger.js";

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * HTTPリクエストを担当
 */
export class HttpClient implements IFileSizeChecker {
  /**
   * URLのファイルサイズを取得
   * @param url 対象URL
   * @returns ファイルサイズ（バイト）
   */
  async getFileSize(url: string): Promise<number> {
    const startTime = Date.now();
    logger.debug("HTTP HEAD request started", { url });

    return new Promise((resolve, reject) => {
      // req.setTimeout() はソケットの非アクティブタイムアウトであり、
      // レスポンス受信後も解除されない。keepAlive でソケットがプールに残ると
      // 成功済みのリクエストに対して発火してしまうため、明示的に管理する。
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const settle = (finish: () => void): void => {
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        finish();
      };

      const req = https.request(url, { method: "HEAD" }, (res) => {
        // HEAD にボディはないが、明示的に消費してソケットを解放する
        res.resume();

        const duration = Date.now() - startTime;
        const contentLength = res.headers["content-length"];

        if (contentLength) {
          const size = parseInt(contentLength, 10);
          logger.debug("HTTP HEAD request completed", {
            url,
            statusCode: res.statusCode,
            contentLength: size,
            duration: `${duration}ms`,
          });
          settle(() => resolve(size));
        } else {
          logger.warn("HTTP HEAD request missing Content-Length header", {
            url,
            statusCode: res.statusCode,
            duration: `${duration}ms`,
          });
          settle(() => reject(new Error("Could not get Content-Length Header...")));
        }
      });

      req.on("error", (err) => {
        const duration = Date.now() - startTime;
        settle(() => {
          logger.error("HTTP HEAD request failed", { url, error: err.message, duration: `${duration}ms` });
          reject(err);
        });
      });

      // リクエスト生成が同期的に throw した場合はここへ到達せず、タイマーも作られない。
      // 同期的に解決済みの場合もタイマーは不要。
      if (!settled) {
        timer = setTimeout(() => {
          req.destroy(new Error(`HTTP HEAD request timed out after ${REQUEST_TIMEOUT_MS}ms`));
        }, REQUEST_TIMEOUT_MS);
      }

      req.end();
    });
  }
}
