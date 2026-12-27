/** 元メッセージに対して Bot が送ったメッセージ */
export interface ReplyInfo {
  replyIds: string[];
  channelId: string;
}

/** 元メッセージと Bot の返信の対応を記録する。元メッセージの削除時に返信を消すために使う */
export interface IReplyLogger {
  logReply(origMsgId: string, info: ReplyInfo): Promise<void>;
  popReply(origMsgId: string): Promise<ReplyInfo | null>;
  deleteReply(origMsgId: string): Promise<void>;
}
