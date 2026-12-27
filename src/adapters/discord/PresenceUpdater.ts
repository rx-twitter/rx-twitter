import { DASHBOARD_VERSION_FALLBACK } from "@rx-twitter/shared";
import type { Client } from "discord.js";

/**
 * Bot のステータスに、版と導入サーバー数を表示する
 */
export class PresenceUpdater {
  constructor(
    private readonly client: Client,
    private readonly botVersion: string,
    /** Dashboard が起動時に記録した版。記録が無ければ null */
    private readonly getDashboardVersion: () => Promise<string | null>
  ) {}

  async update(): Promise<void> {
    const dashboardVersion = await this.formatDashboardVersion();
    const serverCount = this.client.guilds.cache.size;
    this.client.user?.setActivity(`v${this.botVersion}(Dashboard ${dashboardVersion}), 導入サーバー数: ${serverCount}`);
  }

  private async formatDashboardVersion(): Promise<string> {
    try {
      const version = await this.getDashboardVersion();
      return version ? `v${version}` : DASHBOARD_VERSION_FALLBACK;
    } catch {
      // Redis に届かないだけなので、代わりの表示にする
      return DASHBOARD_VERSION_FALLBACK;
    }
  }
}
