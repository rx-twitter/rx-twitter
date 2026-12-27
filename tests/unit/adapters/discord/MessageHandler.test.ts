import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelType, type ContainerBuilder, MessageFlags } from "discord.js";

import type { ITwitterAdapter } from "#/adapters/twitter/TweetFetcher.js";
import type { GuildHandler } from "#/adapters/discord/GuildHandler.js";
import { MessageHandler } from "#/adapters/discord/MessageHandler.js";
import { TweetReplySender } from "#/adapters/discord/TweetReplySender.js";
import { ComponentsV2Builder } from "#/adapters/discord/ComponentsV2Builder.js";
import type { IReplyLogger } from "#/core/models/ReplyLog.js";
import type { ChannelConfigService } from "#/core/services/ChannelConfigService.js";
import type { BanService } from "#/core/services/BanService.js";
import type { ArticlePostService } from "#/core/services/ArticlePostService.js";
import type { TweetProcessor } from "#/core/services/TweetProcessor.js";
import { createMockTweet } from "../../../fixtures/mock-tweets.js";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const createMockClient = () =>
  ({
    user: { id: "bot-user-id" },
    on: vi.fn(),
  }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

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
  let replyLogger: IReplyLogger;
  let articlePostService: ArticlePostService;
  let isUserBanned: ReturnType<typeof vi.fn>;
  let refreshIfRequested: ReturnType<typeof vi.fn>;
  let handler: MessageHandler;

  /** 返信の組み立てと送信は本物を使い、外部とのやり取りだけをモックにする */
  const createHandler = (
    channelConfigService = {
      isChannelAllowed: vi.fn().mockResolvedValue(true),
      getMaxUrlsPerMessage: vi.fn().mockResolvedValue(3),
    } as unknown as ChannelConfigService,
  ): MessageHandler => {
    return new MessageHandler({
      processor,
      twitterAdapter,
      replySender: new TweetReplySender(replyLogger, new ComponentsV2Builder()),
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

    replyLogger = {
      logReply: vi.fn().mockResolvedValue(undefined),
      popReply: vi.fn().mockResolvedValue(null),
      deleteReply: vi.fn().mockResolvedValue(undefined),
    };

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
  describe("handleMessage - 返信の形式", () => {
    const TWEET_URL = "https://x.com/user/status/123456789";

    const payloadOf = (message: ReturnType<typeof createMockMessage>) =>
      vi.mocked(message.reply).mock.calls[0][0] as Record<string, unknown>;

    it("Components v2 のフラグを立てて送信する", async () => {
      const message = createMockMessage();

      await handler.handleMessage(createMockClient(), message);

      const payload = payloadOf(message);
      expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
      expect(payload.components).toBeDefined();
      // v2 では content も embeds も併用できない
      expect(payload.embeds).toBeUndefined();
      expect(payload.content).toBeUndefined();
    });

    it("動画は添付も別投稿もせず、URL を返信に直接埋め込む", async () => {
      const video = { url: "https://video.twimg.com/a/b.mp4", thumbnailUrl: "https://v/t.jpg", type: "video" as const };
      vi.mocked(twitterAdapter.fetchTweet).mockResolvedValue(createMockTweet({ media: [video] }));
      const message = createMockMessage();

      await handler.handleMessage(createMockClient(), message);

      expect(message.reply).toHaveBeenCalledTimes(1);
      expect(message.channel.send).not.toHaveBeenCalled();
      const payload = payloadOf(message);
      expect(JSON.stringify(payload.components)).toContain(video.url);
      expect(payload.files).toBeUndefined();
    });

    it("スポイラーは Container のぼかしで表現する", async () => {
      vi.mocked(processor.categorizeBySpoiler).mockReturnValue({ normal: [], spoiler: [TWEET_URL] });
      const message = createMockMessage();

      await handler.handleMessage(createMockClient(), message);

      const [container] = payloadOf(message).components as ContainerBuilder[];
      expect(container.toJSON().spoiler).toBe(true);
    });

    it("元メッセージと一緒に消せるよう、返信を記録する", async () => {
      await handler.handleMessage(createMockClient(), createMockMessage());

      expect(replyLogger.logReply).toHaveBeenCalledWith("msg-id", { replyIds: ["reply-msg-id"], channelId: "channel-id" });
    });
  });
});
