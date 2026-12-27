import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelType, type ContainerBuilder, MessageFlags } from "discord.js";

import type { ITwitterAdapter } from "#/adapters/twitter/TweetFetcher.js";
import type { GuildHandler } from "#/adapters/discord/GuildHandler.js";
import { MessageHandler } from "#/adapters/discord/MessageHandler.js";
import { SpoilerReply } from "#/adapters/discord/SpoilerReply.js";
import { TweetReplySender } from "#/adapters/discord/TweetReplySender.js";
import {
  type IFileManager,
  type IVideoDownloader,
  VideoAttachments,
} from "#/adapters/discord/VideoAttachments.js";
import { ComponentsV2Builder } from "#/adapters/discord/ComponentsV2Builder.js";
import type { IReplyLogger } from "#/core/models/ReplyLog.js";
import type { ChannelConfigService } from "#/core/services/ChannelConfigService.js";
import type { BanService } from "#/core/services/BanService.js";
import type { ArticlePostService } from "#/core/services/ArticlePostService.js";
import type { MediaHandler } from "#/core/services/MediaHandler.js";
import type { TweetProcessor } from "#/core/services/TweetProcessor.js";
import type { DiscordEmbedBuilder } from "#/adapters/discord/EmbedBuilder.js";
import { createMockTweet } from "../../../fixtures/mock-tweets.js";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const createMockClient = () =>
  ({
    user: { id: "bot-user-id" },
    on: vi.fn(),
  }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * createMessageComponentCollector を備えた返信メッセージのモック。
 * collect / end のハンドラを控えておき、テストから任意に発火できるようにする。
 */
const createMockReplyMessage = () => {
  const handlers: Record<string, (...args: unknown[]) => unknown> = {};
  const collector = {
    on: vi.fn((event: string, fn: (...args: unknown[]) => unknown) => {
      handlers[event] = fn;
      return collector;
    }),
    stop: vi.fn(),
  };

  return {
    id: "reply-msg-id",
    edit: vi.fn().mockResolvedValue(undefined),
    createMessageComponentCollector: vi.fn().mockReturnValue(collector),
    collector,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    emit: (event: string, ...args: unknown[]) => handlers[event]?.(...args) as any,
    hasHandler: (event: string) => Boolean(handlers[event]),
  };
};

const createMockButtonInteraction = () => ({
  isButton: vi.fn().mockReturnValue(true),
  customId: "reveal_spoiler_msg-id",
  deferReply: vi.fn().mockResolvedValue(undefined),
  editReply: vi.fn().mockResolvedValue(undefined),
});

const createMockMessage = (overrides: Record<string, unknown> = {}) =>
  ({
    author: { bot: false, id: "user-id" },
    channel: {
      type: ChannelType.GuildText,
      sendTyping: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockResolvedValue({ id: "channel-msg-id" }),
    },
    content: "Check this https://x.com/user/status/123456789",
    id: "msg-id",
    guildId: "guild-id",
    channelId: "channel-id",
    guild: null,
    suppressEmbeds: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue({ id: "reply-msg-id" }),
    ...overrides,
  }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("MessageHandler", () => {
  let processor: TweetProcessor;
  let twitterAdapter: ITwitterAdapter;
  let embedBuilder: DiscordEmbedBuilder;
  let mediaHandler: MediaHandler;
  let fileManager: IFileManager;
  let videoDownloader: IVideoDownloader;
  let replyLogger: IReplyLogger;
  let articlePostService: ArticlePostService;
  let componentsV2Builder: ComponentsV2Builder;
  let isUserBanned: ReturnType<typeof vi.fn>;
  let refreshIfRequested: ReturnType<typeof vi.fn>;
  let handler: MessageHandler;

  /** 返信の組み立てと送信は本物を使い、外部とのやり取りだけをモックにする */
  const createHandler = (
    channelConfigService = {
      isChannelAllowed: vi.fn().mockResolvedValue(true),
      getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
      getEmbedVersion: vi.fn().mockResolvedValue("v2"),
    } as unknown as ChannelConfigService,
  ): MessageHandler => {
    const videoAttachments = new VideoAttachments(mediaHandler, fileManager, videoDownloader, "/tmp");
    return new MessageHandler({
      processor,
      twitterAdapter,
      replySender: new TweetReplySender({
        replyLogger,
        channelConfigService,
        embedBuilder,
        componentsV2Builder,
        mediaHandler,
        videoAttachments,
        spoilerReply: new SpoilerReply(videoAttachments),
      }),
      channelConfigService,
      banService: { isUserBanned } as unknown as BanService,
      articlePostService,
      guildHandler: { refreshIfRequested } as unknown as GuildHandler,
    });
  };

  beforeEach(() => {
    isUserBanned = vi.fn().mockResolvedValue(false);
    refreshIfRequested = vi.fn().mockResolvedValue(undefined);

    processor = {
      extractUrls: vi
        .fn()
        .mockReturnValue(["https://x.com/user/status/123456789"]),
      categorizeBySpoiler: vi.fn().mockReturnValue({
        normal: ["https://x.com/user/status/123456789"],
        spoiler: [],
      }),
      extractArticleId: vi.fn().mockReturnValue(undefined),
    } as unknown as TweetProcessor;

    twitterAdapter = {
      fetchTweet: vi.fn().mockResolvedValue(createMockTweet()),
    };

    embedBuilder = {
      build: vi.fn().mockReturnValue([]),
    } as unknown as DiscordEmbedBuilder;

    mediaHandler = {
      filterVideos: vi.fn((media) => media.filter((m: { type: string }) => m.type === "video")),
      filterBySize: vi
        .fn()
        .mockResolvedValue({ downloadable: [], tooLarge: [] }),
    } as unknown as MediaHandler;

    fileManager = {
      createDirectory: vi.fn().mockResolvedValue("/tmp/test/sub"),
      removeTempDirectory: vi.fn().mockResolvedValue(undefined),
      listFiles: vi.fn().mockResolvedValue([]),
    };

    videoDownloader = {
      download: vi.fn().mockResolvedValue(undefined),
    };

    replyLogger = {
      logReply: vi.fn().mockResolvedValue(undefined),
      popReply: vi.fn().mockResolvedValue(null),
      deleteReply: vi.fn().mockResolvedValue(undefined),
    };

    componentsV2Builder = new ComponentsV2Builder();

    articlePostService = {
      resolve: vi.fn(),
      remember: vi.fn().mockResolvedValue(undefined),
    } as unknown as ArticlePostService;

    handler = createHandler();
  });

  describe("handleMessage - 無視すべきメッセージ", () => {
    it("ボットのメッセージは無視する", async () => {
      const client = createMockClient();
      const message = createMockMessage({
        author: { bot: true, id: "other-bot" },
      });

      await handler.handleMessage(client, message);

      expect(processor.extractUrls).not.toHaveBeenCalled();
    });

    it("自分自身（Bot）のメッセージは無視する", async () => {
      const client = createMockClient();
      const message = createMockMessage({
        author: { bot: false, id: "bot-user-id" },
      });

      await handler.handleMessage(client, message);

      expect(processor.extractUrls).not.toHaveBeenCalled();
    });

    it("Twitter URL が含まれないメッセージは処理しない", async () => {
      vi.mocked(processor.extractUrls).mockReturnValue([]);
      const client = createMockClient();
      const message = createMockMessage({ content: "just a normal message" });

      await handler.handleMessage(client, message);

      expect(twitterAdapter.fetchTweet).not.toHaveBeenCalled();
    });
  });

  describe("handleMessage - BAN とチャンネル一覧の更新", () => {
    it("BAN 済みのユーザーのメッセージは処理しない", async () => {
      isUserBanned.mockResolvedValue(true);

      await handler.handleMessage(createMockClient(), createMockMessage({ guild: { id: "guild-id" } }));

      expect(isUserBanned).toHaveBeenCalledWith("user-id");
      expect(refreshIfRequested).not.toHaveBeenCalled();
      expect(twitterAdapter.fetchTweet).not.toHaveBeenCalled();
    });

    it("URL の無いメッセージでも、チャンネル一覧の更新要求を確認する", async () => {
      vi.mocked(processor.extractUrls).mockReturnValue([]);
      const guild = { id: "guild-id" };

      await handler.handleMessage(createMockClient(), createMockMessage({ guild }));

      expect(refreshIfRequested).toHaveBeenCalledWith(guild);
    });
  });

  describe("handleMessage - 複数の URL", () => {
    const urls = [1, 2, 3, 4].map((n) => `https://x.com/user/status/${n}00`);

    beforeEach(() => {
      vi.mocked(processor.extractUrls).mockReturnValue(urls);
      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({ normal: urls, spoiler: [] });
    });

    it("上限までを処理し、無視した件数を知らせて約10秒後に消す", async () => {
      vi.useFakeTimers();
      const deleteNotice = vi.fn().mockRejectedValue(new Error("Unknown Message"));
      const message = createMockMessage({
        reply: vi.fn().mockResolvedValue({ id: "reply-msg-id", delete: deleteNotice }),
      });

      await handler.handleMessage(createMockClient(), message);

      expect(vi.mocked(twitterAdapter.fetchTweet).mock.calls.flat()).toEqual(urls.slice(0, 3));
      expect(message.reply).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: "4件のうち1件は上限超過のため無視しました。" }),
      );
      await vi.advanceTimersByTimeAsync(9_999);
      expect(deleteNotice).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1); // 削除に失敗しても例外にならない
      expect(deleteNotice).toHaveBeenCalledOnce();
      vi.useRealTimers();
    });

    it("1件で例外が起きても、知らせたうえで残りを処理する", async () => {
      vi.mocked(twitterAdapter.fetchTweet).mockRejectedValueOnce(new Error("boom"));
      const message = createMockMessage();

      await handler.handleMessage(createMockClient(), message);

      expect(message.reply).toHaveBeenCalledWith(
        expect.objectContaining({ content: "ツイートの処理中にエラーが発生しました。" }),
      );
      expect(twitterAdapter.fetchTweet).toHaveBeenCalledTimes(3);
      expect(message.suppressEmbeds).toHaveBeenCalledWith(true);
    });
  });

  describe("handleMessage - チャンネル設定チェック", () => {
    it("channelConfigService が不許可を返す場合 URL を処理しない", async () => {
      const channelConfigService = {
        isChannelAllowed: vi.fn().mockResolvedValue(false),
      } as unknown as ChannelConfigService;

      const handlerWithConfig = createHandler(channelConfigService);

      const client = createMockClient();
      const message = createMockMessage();

      await handlerWithConfig.handleMessage(client, message);

      expect(channelConfigService.isChannelAllowed).toHaveBeenCalledWith(
        "guild-id",
        "channel-id",
      );
      expect(twitterAdapter.fetchTweet).not.toHaveBeenCalled();
    });

    it("channelConfigService が許可を返す場合 URL を処理する", async () => {
      const channelConfigService = {
        isChannelAllowed: vi.fn().mockResolvedValue(true),
        getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
      } as unknown as ChannelConfigService;

      const handlerWithConfig = createHandler(channelConfigService);

      const client = createMockClient();
      const message = createMockMessage();

      await handlerWithConfig.handleMessage(client, message);

      expect(twitterAdapter.fetchTweet).toHaveBeenCalledWith(
        "https://x.com/user/status/123456789",
      );
    });

    it("guildId がない場合（DM等）はチャンネル設定チェックをスキップして処理する", async () => {
      const channelConfigService = {
        isChannelAllowed: vi.fn().mockResolvedValue(false),
        getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
      } as unknown as ChannelConfigService;

      const handlerWithConfig = createHandler(channelConfigService);

      const client = createMockClient();
      const message = createMockMessage({ guildId: null });

      await handlerWithConfig.handleMessage(client, message);

      expect(channelConfigService.isChannelAllowed).not.toHaveBeenCalled();
      expect(twitterAdapter.fetchTweet).toHaveBeenCalled();
    });
  });

  describe("handleMessage - ツイート処理", () => {
    it("ツイート取得に成功した場合 Embed を返信する", async () => {
      const client = createMockClient();
      const message = createMockMessage();

      await handler.handleMessage(client, message);

      expect(twitterAdapter.fetchTweet).toHaveBeenCalledWith(
        "https://x.com/user/status/123456789",
      );
      expect(message.reply).toHaveBeenCalledWith(
        expect.objectContaining({ allowedMentions: { repliedUser: false } }),
      );
      expect(replyLogger.logReply).toHaveBeenCalledWith(
        "msg-id",
        expect.objectContaining({ channelId: "channel-id" }),
      );
    });

    it("ツイート取得に失敗した場合（undefined）エラーメッセージを返信する", async () => {
      vi.mocked(twitterAdapter.fetchTweet).mockResolvedValue(undefined);
      const client = createMockClient();
      const message = createMockMessage();

      await handler.handleMessage(client, message);

      expect(message.reply).toHaveBeenCalledWith(
        expect.objectContaining({ content: "ツイートの取得に失敗しました。" }),
      );
      expect(message.suppressEmbeds).not.toHaveBeenCalled();
    });

    it("記事付きポストの取得時に記事IDと共有元ポストURLを保存する", async () => {
      vi.mocked(twitterAdapter.fetchTweet).mockResolvedValue(
        createMockTweet({
          article: {
            id: "2079240895006904322",
            title: "記事タイトル",
            previewText: "記事のプレビュー",
          },
        }),
      );
      const message = createMockMessage();

      await handler.handleMessage(createMockClient(), message);

      expect(articlePostService.remember).toHaveBeenCalledWith(
        "2079240895006904322",
        "https://x.com/test_user/status/123456789",
      );
      expect(message.suppressEmbeds).toHaveBeenCalledWith(true);
    });

    it("保存済みの記事本体URLを共有元ポストURLへ解決して取得する", async () => {
      const articleUrl = "https://x.com/i/article/2079240895006904322";
      vi.mocked(processor.extractUrls).mockReturnValue([articleUrl]);
      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({
        normal: [articleUrl],
        spoiler: [],
      });
      vi.mocked(processor.extractArticleId).mockReturnValue("2079240895006904322");
      vi.mocked(articlePostService.resolve).mockResolvedValue("https://x.com/user/status/123");
      const message = createMockMessage({ content: articleUrl });

      await handler.handleMessage(createMockClient(), message);

      expect(articlePostService.resolve).toHaveBeenCalledWith("2079240895006904322");
      expect(twitterAdapter.fetchTweet).toHaveBeenCalledWith("https://x.com/user/status/123");
      expect(message.suppressEmbeds).toHaveBeenCalledWith(true);
    });

    it("未観測の記事本体URLでは共有元ポストURLを案内して元Embedを抑制しない", async () => {
      const articleUrl = "https://x.com/i/article/2079240895006904322";
      vi.mocked(processor.extractUrls).mockReturnValue([articleUrl]);
      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({
        normal: [articleUrl],
        spoiler: [],
      });
      vi.mocked(processor.extractArticleId).mockReturnValue("2079240895006904322");
      vi.mocked(articlePostService.resolve).mockResolvedValue(undefined);
      const message = createMockMessage({ content: articleUrl });

      await handler.handleMessage(createMockClient(), message);

      expect(twitterAdapter.fetchTweet).not.toHaveBeenCalled();
      expect(message.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: "記事情報を取得できませんでした。記事の共有元ポストURLを送信してください。",
        }),
      );
      expect(message.suppressEmbeds).not.toHaveBeenCalled();
    });
  });
  describe("handleMessage - スポイラー投稿のボタン待ち受け", () => {
    const setupSpoiler = () => {
      // ボタン方式は v1 の挙動。既定は v2 のため明示的に選ぶ
      const url = "https://x.com/user/status/123456789";
      vi.mocked(processor.extractUrls).mockReturnValue([url]);
      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({
        normal: [],
        spoiler: [url],
      });

      const replyMessage = createMockReplyMessage();
      const message = createMockMessage({
        reply: vi.fn().mockResolvedValue(replyMessage),
      });

      handler = createHandler({
          isChannelAllowed: vi.fn().mockResolvedValue(true),
          getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
          getEmbedVersion: vi.fn().mockResolvedValue("v1"),
        } as unknown as ChannelConfigService);

      return { message, replyMessage };
    };

    it("グローバルな interactionCreate リスナーを登録しない", async () => {
      const { message } = setupSpoiler();
      const client = createMockClient();

      await handler.handleMessage(client, message);

      expect(client.on).not.toHaveBeenCalled();
    });

    it("返信メッセージ単位の collector で待ち受ける", async () => {
      const { message, replyMessage } = setupSpoiler();

      await handler.handleMessage(createMockClient(), message);

      expect(replyMessage.createMessageComponentCollector).toHaveBeenCalledTimes(1);
      expect(replyMessage.createMessageComponentCollector).toHaveBeenCalledWith(
        expect.objectContaining({ time: 24 * 60 * 60 * 1000 }),
      );
    });

    it("spoiler を複数投稿しても collector はメッセージごとに閉じる", async () => {
      const { message: first } = setupSpoiler();
      const { message: second } = setupSpoiler();
      const client = createMockClient();

      await handler.handleMessage(client, first);
      await handler.handleMessage(client, second);

      // リスナーが client へ積まれていないこと（リークしないこと）
      expect(client.on).not.toHaveBeenCalled();
    });

    it("ボタン押下でエフェメラル応答を返す", async () => {
      const { message, replyMessage } = setupSpoiler();
      await handler.handleMessage(createMockClient(), message);

      const interaction = createMockButtonInteraction();
      await replyMessage.emit("collect", interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith(
        expect.objectContaining({ ephemeral: true }),
      );
      expect(interaction.editReply).toHaveBeenCalled();
    });

    it("メディア取得に失敗した場合はエラーメッセージを返す", async () => {
      const { message, replyMessage } = setupSpoiler();
      vi.mocked(fileManager.createDirectory).mockRejectedValue(new Error("disk full"));
      await handler.handleMessage(createMockClient(), message);

      const interaction = createMockButtonInteraction();
      await replyMessage.emit("collect", interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: "コンテンツの取得に失敗しました。" }),
      );
    });

    it("期限切れでボタンを無効化する", async () => {
      const { message, replyMessage } = setupSpoiler();
      await handler.handleMessage(createMockClient(), message);

      expect(replyMessage.hasHandler("end")).toBe(true);
      await replyMessage.emit("end");

      expect(replyMessage.edit).toHaveBeenCalledTimes(1);
      const editArg = vi.mocked(replyMessage.edit).mock.calls[0][0] as {
        components: { components: { data: { disabled?: boolean; label?: string } }[] }[];
      };
      const expiredButton = editArg.components[0].components[0].data;
      expect(expiredButton.disabled).toBe(true);
      // 押せないボタンになるため、ラベル自体で期限切れと分かるようにする
      expect(expiredButton.label).toBe("表示期限が切れました");
    });

    it("期限切れ時にメッセージが削除済みでも例外を投げない", async () => {
      const { message, replyMessage } = setupSpoiler();
      await handler.handleMessage(createMockClient(), message);

      vi.mocked(replyMessage.edit).mockRejectedValue(new Error("Unknown Message"));

      await expect(replyMessage.emit("end")).resolves.not.toThrow();
    });
  });
  describe("handleMessage - 埋め込み方式の出し分け", () => {
    const setup = (embedVersion: "v1" | "v2") => {
      const replyMessage = createMockReplyMessage();
      const message = createMockMessage({
        reply: vi.fn().mockResolvedValue(replyMessage),
        guild: { premiumTier: 0 },
      });
      const configService = {
        isChannelAllowed: vi.fn().mockResolvedValue(true),
        getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
        getEmbedVersion: vi.fn().mockResolvedValue(embedVersion),
      } as unknown as ChannelConfigService;

      const h = createHandler(configService);

      return { handler: h, message, replyMessage, configService };
    };

    it("v1 では従来どおり embeds で送信する", async () => {
      const { handler: h, message } = setup("v1");

      await h.handleMessage(createMockClient(), message);

      const payload = vi.mocked(message.reply).mock.calls[0][0] as Record<string, unknown>;
      expect(payload.embeds).toBeDefined();
      expect(payload.components).toBeUndefined();
    });

    it("v2 では Components v2 のフラグを立てて送信する", async () => {
      const { handler: h, message } = setup("v2");

      await h.handleMessage(createMockClient(), message);

      const payload = vi.mocked(message.reply).mock.calls[0][0] as Record<string, unknown>;
      expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
      expect(payload.components).toBeDefined();
      // v2 では content も embeds も併用できない
      expect(payload.embeds).toBeUndefined();
      expect(payload.content).toBeUndefined();
    });

    it("v2 では動画を別メッセージで投稿しない", async () => {
      const { handler: h, message } = setup("v2");
      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({
        normal: ["https://x.com/user/status/123456789"],
        spoiler: [],
      });
      vi.mocked(twitterAdapter.fetchTweet).mockResolvedValue(
        createMockTweet({
          media: [{ url: "https://v.test/1.mp4", thumbnailUrl: "https://v.test/1.jpg", type: "video" }],
        }),
      );

      await h.handleMessage(createMockClient(), message);

      // 送信は返信の1通のみ。チャンネルへの直接送信は発生しない
      expect(message.reply).toHaveBeenCalledTimes(1);
      expect(message.channel.send).not.toHaveBeenCalled();
    });

    it("guild 設定を参照して方式を決める", async () => {
      const { handler: h, message, configService } = setup("v2");

      await h.handleMessage(createMockClient(), message);

      expect(configService.getEmbedVersion).toHaveBeenCalledWith(message.guildId);
    });
  });

  describe("handleMessage - v2 のスポイラー", () => {
    const setupSpoiler = () => {
      const replyMessage = createMockReplyMessage();
      const message = createMockMessage({
        reply: vi.fn().mockResolvedValue(replyMessage),
        guild: { premiumTier: 0 },
      });
      const configService = {
        isChannelAllowed: vi.fn().mockResolvedValue(true),
        getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
        getEmbedVersion: vi.fn().mockResolvedValue("v2"),
      } as unknown as ChannelConfigService;

      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({
        normal: [],
        spoiler: ["https://x.com/user/status/123456789"],
      });

      const h = createHandler(configService);

      return { handler: h, message, replyMessage };
    };

    it("ボタンを使わずネイティブのぼかしで表現する", async () => {
      const { handler: h, message, replyMessage } = setupSpoiler();

      await h.handleMessage(createMockClient(), message);

      const payload = vi.mocked(message.reply).mock.calls[0][0] as Record<string, unknown>;
      expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
      const [container] = payload.components as ContainerBuilder[];
      expect(container.toJSON().spoiler).toBe(true);
      // v1 のボタン方式で使う collector は張らない
      expect(replyMessage.createMessageComponentCollector).not.toHaveBeenCalled();
    });
  });
  describe("handleMessage - v1 のダウンロード失敗", () => {
    it("失敗した動画は URL としてリンクに回す", async () => {
      const replyMessage = createMockReplyMessage();
      const message = createMockMessage({
        reply: vi.fn().mockResolvedValue(replyMessage),
        guild: { premiumTier: 0 },
      });
      const video = { url: "https://v.test/1.mp4", thumbnailUrl: "https://v.test/1.jpg", type: "video" as const };

      // 失敗フォールバックは v1 のスポイラー展開経路にある。
      // v2 は URL を直接埋め込むためダウンロードしない。
      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({
        normal: [],
        spoiler: ["https://x.com/user/status/123456789"],
      });
      vi.mocked(twitterAdapter.fetchTweet).mockResolvedValue(createMockTweet({ media: [video] }));
      vi.mocked(mediaHandler.filterBySize).mockResolvedValue({ downloadable: [video], tooLarge: [] });
      vi.mocked(videoDownloader.download).mockRejectedValue(new Error("network error"));

      const h = createHandler({
          isChannelAllowed: vi.fn().mockResolvedValue(true),
          getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
          getEmbedVersion: vi.fn().mockResolvedValue("v1"),
        } as unknown as ChannelConfigService);

      await h.handleMessage(createMockClient(), message);

      const interaction = createMockButtonInteraction();
      await replyMessage.emit("collect", interaction);

      // 対象経路を実際に通っていること
      expect(videoDownloader.download).toHaveBeenCalled();
      // 添付にもリンクにも現れず消える、という状態にしない
      const editArg = vi.mocked(interaction.editReply).mock.calls[0][0] as Record<string, unknown>;
      expect(String(editArg.content)).toContain(video.url);
    });
  });

  describe("handleMessage - v2 は動画をダウンロードしない", () => {
    const setup = () => {
      const replyMessage = createMockReplyMessage();
      const message = createMockMessage({
        reply: vi.fn().mockResolvedValue(replyMessage),
        guild: { premiumTier: 0 },
      });
      const video = { url: "https://video.twimg.com/a/b.mp4", thumbnailUrl: "https://v/t.jpg", type: "video" as const };
      vi.mocked(twitterAdapter.fetchTweet).mockResolvedValue(createMockTweet({ media: [video] }));

      const h = createHandler({
          isChannelAllowed: vi.fn().mockResolvedValue(true),
          getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
          getEmbedVersion: vi.fn().mockResolvedValue("v2"),
        } as unknown as ChannelConfigService);

      return { handler: h, message, video };
    };

    it("動画URLを直接埋め込む", async () => {
      const { handler: h, message, video } = setup();

      await h.handleMessage(createMockClient(), message);

      const payload = vi.mocked(message.reply).mock.calls[0][0] as Record<string, unknown>;
      expect(JSON.stringify(payload.components)).toContain(video.url);
    });

    it("ダウンロードも一時ディレクトリ作成も行わない", async () => {
      const { handler: h, message } = setup();

      await h.handleMessage(createMockClient(), message);

      expect(videoDownloader.download).not.toHaveBeenCalled();
      expect(fileManager.createDirectory).not.toHaveBeenCalled();
    });

    it("添付ファイルを伴わない", async () => {
      const { handler: h, message } = setup();

      await h.handleMessage(createMockClient(), message);

      const payload = vi.mocked(message.reply).mock.calls[0][0] as Record<string, unknown>;
      expect(payload.files ?? []).toHaveLength(0);
    });

    it("サイズ判定を行わない（上限の影響を受けない）", async () => {
      const { handler: h, message } = setup();

      await h.handleMessage(createMockClient(), message);

      expect(mediaHandler.filterBySize).not.toHaveBeenCalled();
    });
  });
});
