import type { Client } from "discord.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#/utils/logger.js", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MessageDeleteHandler } from "#/adapters/discord/MessageDeleteHandler.js";
import type { IReplyLogger } from "#/core/models/ReplyLog.js";
import logger from "#/utils/logger.js";

describe("MessageDeleteHandler", () => {
  let popReply: ReturnType<typeof vi.fn>;
  let deleteReply: ReturnType<typeof vi.fn>;
  let fetchChannel: ReturnType<typeof vi.fn>;
  let deleted: string[];
  let handler: MessageDeleteHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    deleted = [];
    popReply = vi.fn().mockResolvedValue({ replyIds: ["r1", "r2"], channelId: "c1" });
    deleteReply = vi.fn().mockResolvedValue(undefined);
    fetchChannel = vi.fn().mockResolvedValue({
      isTextBased: () => true,
      messages: {
        fetch: vi.fn(async (id: string) => {
          if (id === "gone") throw new Error("Unknown Message");
          return { delete: async () => deleted.push(id) };
        }),
      },
    });
    handler = new MessageDeleteHandler(
      { channels: { fetch: fetchChannel } } as unknown as Client,
      { popReply, deleteReply } as unknown as IReplyLogger
    );
  });

  it("元メッセージに対する返信をすべて消し、記録も消す", async () => {
    await handler.handle("m1");

    expect(fetchChannel).toHaveBeenCalledWith("c1");
    expect(deleted).toEqual(["r1", "r2"]);
    expect(deleteReply).toHaveBeenCalledWith("m1");
  });

  it("返信していないメッセージでは何もしない", async () => {
    popReply.mockResolvedValue(null);

    await handler.handle("m1");

    expect(fetchChannel).not.toHaveBeenCalled();
  });

  it("消せない返信があっても、残りの返信と記録を消す", async () => {
    popReply.mockResolvedValue({ replyIds: ["gone", "r2"], channelId: "c1" });

    await handler.handle("m1");

    expect(deleted).toEqual(["r2"]);
    expect(deleteReply).toHaveBeenCalledWith("m1");
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it.each([null, { isTextBased: () => false }])("チャンネルが使えなければ記録を残す", async (channel) => {
    fetchChannel.mockResolvedValue(channel);

    await handler.handle("m1");

    expect(deleteReply).not.toHaveBeenCalled();
  });

  it("チャンネルを取得できなくても例外を投げない", async () => {
    fetchChannel.mockRejectedValue(new Error("Missing Access"));

    await expect(handler.handle("m1")).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
  });
});
