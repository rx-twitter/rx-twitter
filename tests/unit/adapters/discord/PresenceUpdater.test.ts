import type { Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";

import { PresenceUpdater } from "#/adapters/discord/PresenceUpdater.js";

describe("PresenceUpdater", () => {
  const update = async (getDashboardVersion: () => Promise<string | null>): Promise<unknown> => {
    const setActivity = vi.fn();
    const client = { guilds: { cache: { size: 12 } }, user: { setActivity } } as unknown as Client;

    await new PresenceUpdater(client, "3.1.1", getDashboardVersion).update();

    return setActivity.mock.calls[0]?.[0];
  };

  it("Bot と Dashboard の版、導入サーバー数を表示する", async () => {
    expect(await update(async () => "1.2.3")).toBe("v3.1.1(Dashboard v1.2.3), 導入サーバー数: 12");
  });

  it.each([
    ["記録が無い", async () => null],
    [
      "取得に失敗した",
      async () => {
        throw new Error("ECONNREFUSED");
      },
    ],
  ])("Dashboard の版が分からないとき（%s）は代わりの表示にする", async (_, getVersion) => {
    expect(await update(getVersion)).toBe("v3.1.1(Dashboard 未接続), 導入サーバー数: 12");
  });
});
