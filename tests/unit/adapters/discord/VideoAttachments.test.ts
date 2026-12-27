import { type Guild, GuildPremiumTier } from "discord.js";
import { beforeEach, describe, expect, it, type Mocked, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  type IFileManager,
  type IVideoDownloader,
  type PreparedVideos,
  VideoAttachments,
} from "#/adapters/discord/VideoAttachments.js";
import type { TweetMedia } from "#/core/models/Tweet.js";
import { type IFileSizeChecker, MediaHandler } from "#/core/services/MediaHandler.js";

const MiB = 1024 * 1024;
const video = (name: string): TweetMedia => ({ url: `https://v.test/${name}`, thumbnailUrl: "", type: "video" });
const photo: TweetMedia = { url: "https://v.test/photo.jpg", thumbnailUrl: "", type: "photo" };

describe("VideoAttachments", () => {
  let sizes: Record<string, number>;
  let fileManager: Mocked<IFileManager>;
  let videoDownloader: Mocked<IVideoDownloader>;

  const create = (mediaSizeCap?: number): VideoAttachments => {
    const checker: IFileSizeChecker = { getFileSize: async (url) => sizes[url.split("/").at(-1) ?? ""] };
    return new VideoAttachments(new MediaHandler(checker), fileManager, videoDownloader, "/tmp/base", mediaSizeCap);
  };

  const prepare = (media: TweetMedia[], guild: Guild | null = null, cap?: number): Promise<PreparedVideos> =>
    create(cap).withVideos(media, guild, async (videos) => videos);

  beforeEach(() => {
    sizes = { small: MiB, big: 20 * MiB };
    fileManager = {
      createDirectory: vi.fn(async (dir: string) => dir),
      removeTempDirectory: vi.fn(async (_dir: string) => undefined),
      listFiles: vi.fn(async (_dir: string) => ["output1.mp4"]),
    };
    videoDownloader = { download: vi.fn(async (_url: string, _path: string) => undefined) };
  });

  it("動画だけをダウンロードし、保存先のパスを渡す", async () => {
    const { files, tooLarge, failed } = await prepare([photo, video("small")]);

    const dir = fileManager.createDirectory.mock.calls[0][0];
    expect(dir).toMatch(/^\/tmp\/base\/[0-9a-f-]{36}$/);
    expect(videoDownloader.download.mock.calls).toEqual([["https://v.test/small", `${dir}/output1.mp4`]]);
    expect(files).toEqual([{ path: `${dir}/output1.mp4`, name: "output1.mp4" }]);
    expect([tooLarge, failed]).toEqual([[], []]);
  });

  it("上限を超える動画はダウンロードせずに返す", async () => {
    const { tooLarge } = await prepare([video("big")]);

    expect(tooLarge).toEqual([video("big")]);
    expect(videoDownloader.download).not.toHaveBeenCalled();
  });

  it("上限はギルドのブーストレベルと運用側のキャップで決まる", async () => {
    const boosted = { premiumTier: GuildPremiumTier.Tier3 } as Guild;

    expect((await prepare([video("big")], boosted)).tooLarge).toEqual([]);
    expect((await prepare([video("big")], boosted, 5 * MiB)).tooLarge).toEqual([video("big")]);
  });

  it("ダウンロードに失敗した動画を返し、残りは用意する", async () => {
    sizes.broken = MiB;
    videoDownloader.download.mockRejectedValueOnce(new Error("404"));

    const { files, failed } = await prepare([video("broken"), video("small")]);

    expect(failed).toEqual([video("broken")]);
    expect(files).toHaveLength(1);
  });

  describe("一時ファイルの後始末", () => {
    it("送信が終わってから消す", async () => {
      const order: string[] = [];
      fileManager.removeTempDirectory.mockImplementation(async () => {
        order.push("remove");
      });

      await create().withVideos([video("small")], null, async () => {
        await Promise.resolve();
        order.push("sent");
      });

      expect(order).toEqual(["sent", "remove"]);
      expect(fileManager.removeTempDirectory).toHaveBeenCalledWith(fileManager.createDirectory.mock.calls[0][0]);
    });

    it("送信に失敗しても消し、失敗は呼び出し元へ伝える", async () => {
      const send = async (): Promise<void> => {
        throw new Error("Request entity too large");
      };

      await expect(create().withVideos([video("small")], null, send)).rejects.toThrow("too large");
      expect(fileManager.removeTempDirectory).toHaveBeenCalledOnce();
    });
  });
});
