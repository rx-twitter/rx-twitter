# ADR 0012: v1（Embed）の表示を廃止し、Components v2 だけにする

- Status: Accepted
- Date: 2026-12-27
- Issue: #739
- 関連: #548（v2 への移行）、ADR 0004（この決定で廃止）

## Context

#548 で既定の表示を Components v2 に切り替え、v1 は `embedVersion: "v1"` を設定した
サーバーだけが使う形で残していた。

v1 は動画を添付するため、サイズの確認、ダウンロード、一時ファイルの後始末、サーバーの
ブーストレベルに応じた上限の判定が要る。スポイラーも、ボタンの待ち受けで実現していた。
v2 は動画の URL を直接埋め込み、スポイラーも Discord のぼかしで表せるため、どれも要らない。

`embedVersion` を切り替える画面は Dashboard に実装されていない。

## Decision

- v1 の表示と、v1 だけが使っていた処理を削除する
- `embedVersion` は読まない。`"v1"` が保存されているサーバーにも v2 で返信する
- `@rx-twitter/shared` から `embedVersion`、`EmbedVersion`、`DEFAULT_EMBED_VERSION` を削除し、
  0.6.0 とする
- 使用状況を調べる `!owner/embed-version` と、添付の上限を下げる `media_max_file_size` も削除する

Redis に保存済みの `embedVersion` は消さない。読まない項目が残っていても害は無い。

## Consequences

### Positive

- Bot が動画をダウンロードしなくなり、帯域と一時的なディスクの使用が無くなる
- 動画の送信に失敗したときの扱い（#582）を考えなくてよくなる
- 表示の変更を 1 か所で済ませられる

### Negative

- v1 の見た目を選べなくなる
- 廃止の前に送った v1 のスポイラーは、更新後にボタンを押しても反応しない

### Mitigation

- スポイラーのボタンはもともと Bot の再起動で失効する（ADR 0004）。元のメッセージは残るため、
  内容は URL から確認できる
- 前に送った v1 の返信も、元のメッセージを消せば一緒に消える。返信の記録の形式は変えていない

## Alternatives considered

- **`embedVersion` の型だけ共有パッケージに残す**: 読む側も書く側も無い項目が、使えるように見えてしまう。
