import { randomUUID } from "node:crypto";
import path from "node:path";

import type { Guild } from "discord.js";

import type { TweetMedia } from "#/core/models/Tweet.js";
import type { MediaHandler } from "#/core/services/MediaHandler.js";
import logger from "#/utils/logger.js";

import { resolveAttachmentLimit } from "./attachmentLimit.js";

export interface IFileManager {
  createDirectory(dirPath: string): Promise<string>;
  removeTempDirectory(dir: string): Promise<void>;
  listFiles(dir: string): Promise<string[]>;
}

export interface IVideoDownloader {
  download(url: string, outputPath: string): Promise<void>;
}

/** 添付できる動画と、添付できなかった動画 */
export interface PreparedVideos {
  files: { path: string; name: string }[];
  /** 添付の上限を超えるか、大きさを確かめられなかった動画 */
  tooLarge: TweetMedia[];
  /** ダウンロードに失敗した動画 */
  failed: TweetMedia[];
}

/**
 * v1 の表示で添付する動画を、一時ディレクトリに用意する
 *
 * v2 は元の URL を MediaGallery へ直接埋め込むため、ここを通らない。
 */
export class VideoAttachments {
  constructor(
    private readonly mediaHandler: MediaHandler,
    private readonly fileManager: IFileManager,
    private readonly videoDownloader: IVideoDownloader,
    private readonly tmpDirBase: string,
    /** 運用側が設定した添付上限のキャップ。未指定なら guild のブーストレベルのみで決まる */
    private readonly mediaSizeCap?: number
  ) {}

  /**
   * 動画を用意して send に渡し、終わったら一時ファイルを消す
   *
   * discord.js は送信のときにファイルを読むため、送信は send の中で終わらせること。
   *
   * @param media ポストのメディア。動画以外は無視する
   * @param guild 添付上限の算出に用いるギルド（DM など guild 外では null）
   */
  async withVideos<T>(
    media: TweetMedia[],
    guild: Guild | null,
    send: (videos: PreparedVideos) => Promise<T>
  ): Promise<T> {
    const dir = path.join(this.tmpDirBase, randomUUID());
    try {
      return await send(await this.prepare(media, guild, dir));
    } finally {
      await this.fileManager.removeTempDirectory(dir);
    }
  }

  private async prepare(media: TweetMedia[], guild: Guild | null, dir: string): Promise<PreparedVideos> {
    await this.fileManager.createDirectory(dir);

    const videos = this.mediaHandler.filterVideos(media);
    const limit = resolveAttachmentLimit(guild, this.mediaSizeCap);
    const { downloadable, tooLarge } = await this.mediaHandler.filterBySize(videos, limit);
    const failed = await this.download(downloadable, dir);

    const names = await this.fileManager.listFiles(dir);
    return { files: names.map((name) => ({ path: path.join(dir, name), name })), tooLarge, failed };
  }

  /** @returns ダウンロードに失敗した動画 */
  private async download(videos: TweetMedia[], dir: string): Promise<TweetMedia[]> {
    const results = await Promise.all(
      videos.map(async (video, index) => {
        try {
          await this.videoDownloader.download(video.url, path.join(dir, `output${index + 1}.mp4`));
          return [];
        } catch (error) {
          logger.error("Video download error", {
            error: error instanceof Error ? error.message : String(error),
            index,
          });
          return [video];
        }
      })
    );
    return results.flat();
  }
}
