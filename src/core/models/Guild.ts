/** Dashboard の設定画面で選べるテキストチャンネル */
export interface TextChannelInfo {
  id: string;
  name: string;
}

/** Bot が参加しているギルドの記録。Dashboard と共有する */
export interface IGuildRepository {
  /** 参加中の印を付ける */
  markJoined(guildId: string): Promise<void>;

  /** 参加中の印とチャンネル一覧を消す。再参加時に全許可へ戻らないよう、設定は残す */
  markLeft(guildId: string): Promise<void>;

  /** チャンネル一覧を保存する */
  saveChannels(guildId: string, channels: TextChannelInfo[]): Promise<void>;

  /** Dashboard がチャンネル一覧の更新を求めているか */
  isChannelRefreshRequested(guildId: string): Promise<boolean>;

  /** チャンネル一覧の更新の求めを取り下げる */
  clearChannelRefreshRequest(guildId: string): Promise<void>;

  /**
   * 参加していないギルドの記録を、設定も含めて消す
   * @returns 消したギルドの数
   */
  deleteOrphans(joinedGuildIds: ReadonlySet<string>): Promise<number>;
}
