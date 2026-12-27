import fs from "node:fs/promises";

import { IFileManager } from "#/adapters/discord/MessageHandler.js";
import logger from "#/utils/logger.js";

/**
 * ファイルシステム操作を担当
 */
export class FileManager implements IFileManager {
  /**
   * 指定パスにディレクトリを作成
   * @param dirPath ディレクトリパス
   * @returns 作成したディレクトリのパス
   */
  async createDirectory(dirPath: string): Promise<string> {
    try {
      await fs.mkdir(dirPath, { recursive: true });
      logger.debug(`Directory created: ${dirPath}`);
      return dirPath;
    } catch (error) {
      logger.error("Failed to create directory", {
        error: error instanceof Error ? error.message : String(error),
        path: dirPath,
      });
      throw error;
    }
  }

  /**
   * 一時ディレクトリを削除
   * @param dir ディレクトリパス
   */
  async removeTempDirectory(dir: string): Promise<void> {
    try {
      await fs.rm(dir, { recursive: true });
      logger.debug(`Temporary directory removed: ${dir}`);
    } catch (error) {
      logger.error("Failed to remove temp directory", {
        error: error instanceof Error ? error.message : String(error),
        path: dir,
      });
      // ディレクトリ削除の失敗は致命的ではないのでエラーをスローしない
    }
  }

  /**
   * ディレクトリ内のファイル一覧を取得
   * @param dir ディレクトリパス
   * @returns ファイル名の配列
   */
  async listFiles(dir: string): Promise<string[]> {
    try {
      const files = await fs.readdir(dir);
      return files;
    } catch (error) {
      logger.error("Failed to list files in directory", {
        error: error instanceof Error ? error.message : String(error),
        path: dir,
      });
      return [];
    }
  }
}
