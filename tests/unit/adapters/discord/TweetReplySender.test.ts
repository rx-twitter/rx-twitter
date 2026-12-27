import { type AttachmentBuilder, ChannelType, type Message } from "discord.js";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { ComponentsV2Builder } from "#/adapters/discord/ComponentsV2Builder.js";
import { DiscordEmbedBuilder } from "#/adapters/discord/EmbedBuilder.js";
import { SpoilerReply } from "#/adapters/discord/SpoilerReply.js";
import { TweetReplySender } from "#/adapters/discord/TweetReplySender.js";
import type { PreparedVideos, VideoAttachments } from "#/adapters/discord/VideoAttachments.js";
import type { IReplyLogger } from "#/core/models/ReplyLog.js";
import type { ChannelConfigService } from "#/core/services/ChannelConfigService.js";
import { MediaHandler } from "#/core/services/MediaHandler.js";
import { createMockTweet } from "../../../fixtures/mock-tweets.js";

const video = (url: string) => ({ url, thumbnailUrl: "https://v.test/t.jpg", type: "video" as const });

/** v1 の動画の投稿。返信の種類の出し分けは MessageHandler.test.ts で確かめる */
describe("TweetReplySender - v1 の動画", () => {
  let prepared: PreparedVideos;
  let logReply: Mock<IReplyLogger["logReply"]>;
  /** チャンネルと返信への送信を、送った順に記録する */
  let sent: [where: string, payload: unknown][];
  let failNextSend: boolean;
  let sender: TweetReplySender;

  const createMessage = (type: ChannelType = ChannelType.GuildText): Message => {
    const record = (where: string) => async (payload: unknown) => {
      if (failNextSend) {
        failNextSend = false;
        throw new Error("Missing Permissions");
      }
      sent.push([where, payload]);
      return { id: `${where}-${sent.length}` };
    };
    return {
      id: "m1",
      guildId: "g1",
      channelId: "c1",
      guild: null,
      channel: { type, send: record("channel") },
      reply: record("reply"),
    } as unknown as Message;
  };

  const tweet = createMockTweet({ media: [video("https://v.test/1.mp4")] });

  beforeEach(() => {
    prepared = { files: [], tooLarge: [], failed: [] };
    logReply = vi.fn().mockResolvedValue(undefined);
    sent = [];
    failNextSend = false;
    const videoAttachments = {
      withVideos: (_media: unknown, _guild: unknown, send: (videos: PreparedVideos) => Promise<void>) => send(prepared),
    } as unknown as VideoAttachments;
    sender = new TweetReplySender({
      replyLogger: { logReply, popReply: vi.fn(), deleteReply: vi.fn() },
      channelConfigService: { getEmbedVersion: async () => "v1" } as unknown as ChannelConfigService,
      embedBuilder: new DiscordEmbedBuilder(),
      componentsV2Builder: new ComponentsV2Builder(),
      mediaHandler: new MediaHandler({ getFileSize: async () => 0 }),
      videoAttachments,
      spoilerReply: new SpoilerReply(videoAttachments),
    });
  });

  it("動画、大きすぎる動画の URL、Embed の順に送り、まとめて消せるよう記録する", async () => {
    prepared = {
      files: [{ path: "/tmp/x/output1.mp4", name: "output1.mp4" }],
      tooLarge: [video("https://v.test/big.mp4")],
      failed: [],
    };

    await sender.sendTweet(createMessage(), tweet, false);

    expect(sent.map(([where]) => where)).toEqual(["channel", "channel", "reply"]);
    const { files } = sent[0][1] as { files: AttachmentBuilder[] };
    expect(files.map((file) => [file.attachment, file.name])).toEqual([["/tmp/x/output1.mp4", "mediaFile.mp4"]]);
    expect(sent[1][1]).toBe("https://v.test/big.mp4");
    expect(logReply).toHaveBeenCalledWith("m1", { replyIds: ["reply-3", "channel-1", "channel-2"], channelId: "c1" });
  });

  it("動画を投稿できなくても、知らせたうえで Embed を返信する", async () => {
    prepared.files = [{ path: "/tmp/x/output1.mp4", name: "output1.mp4" }];
    failNextSend = true;

    await sender.sendTweet(createMessage(), tweet, false);

    expect(sent[0]).toEqual(["channel", "ファイルの送信に失敗しました"]);
    expect(sent[1][0]).toBe("reply");
  });

  it("サーバーのテキストチャンネル以外では、動画を投稿せず返信だけにする", async () => {
    prepared = { ...prepared, tooLarge: [video("https://v.test/big.mp4")] };

    await sender.sendTweet(createMessage(ChannelType.PublicThread), tweet, false);

    expect(sent.map(([where]) => where)).toEqual(["reply"]);
  });
});
