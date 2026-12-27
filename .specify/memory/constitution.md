# discord-twitter-embed-rx コンスティテューション

ここには必ず守る原則だけを置く。設計の具体的な基準（責務の粒度、DI、DRY、KISS、避ける実装）は
`AGENTS.md` の「設計のルール」に従う。原則どうしがぶつかったら KISS を優先する。

## コア原則

### I. クリーンコード（交渉不可）

すべての実装コードは保守性を最優先とする。\
以下のルールを常に遵守しなければならない（MUST）:

- 意図が自明な命名を採用すること（省略形・単一文字変数名は原則禁止）。
- 関数・メソッドは副作用を最小化し、戻り値の型を明示すること。
- 魔法の数値・文字列はすべて定数または Enum として抽出すること。
- 同じ知識やルールは1か所だけで定義すること（DRY）。見た目が似ているだけで、
  変更される理由が違うコードは共通化しないこと。

**根拠**: レイヤードアーキテクチャ（Core / Adapter / Infrastructure）を持つこの構成では、
各層の境界を越えるコードの可読性がバグ混入リスクと直結する。
クリーンコードは長期的な開発速度の根幹である。

---

### II. 早期リターン（ガード節）

条件分岐においては、早期リターン（ガード節）パターンを必ず採用しなければならない（MUST）。

- 正常系フローを関数末尾に1つだけ置き、エラー・境界条件を先頭でガードすること。
- ネストが2段以上になるケースは早期リターンに書き直すこと。
- `else` ブロックは早期リターン後に残すことを禁止する。

```typescript
// NG
function handleMessage(message: Message | null) {
  if (message !== null) {
    if (containsTwitterUrl(message)) {
      processMessage(message);
    }
  }
}

// OK
function handleMessage(message: Message | null): void {
  if (message === null) return;
  if (!containsTwitterUrl(message)) return;
  processMessage(message);
}
```

**根拠**:
早期リターンはネストの深さを自然に抑制し、テストケースの可視性を高める。

---

### III. テスト容易性ファースト

すべてのモジュールはテストコードが書きやすい設計でなければならない（MUST）。

- 依存関係は引数注入（DI）で渡し、モジュール内部でのハードコードを禁止する。
- Discord.js・外部 Twitter API など副作用を持つライブラリへの直接呼び出しは、
  薄いアダプター層（`ITwitterAdapter`・`ComponentsV2Builder` など）を介してのみ行う。
- テスト対象の関数は純粋関数を優先し、グローバル状態への依存を最小化すること。
- Vitest を用いたユニットテストを各ドメインモジュールに対して作成すること。

**根拠**:
Discord イベントハンドリングと外部 API 呼び出しは実装が複雑になりやすい。
テスト可能な設計は早期にリグレッションを検出し、リファクタリングを安全に行う土台を提供する。

---

### IV. 関数は1つのことだけをする

1つの関数・メソッドは1つのことだけをしなければならない（MUST）。

- 名前で説明しきれない関数は分けること。
- 計算や判断は純粋関数にし、通信・保存・送信などの副作用と分けること。
- 行数を合否の基準にしないこと。30行を超えたら、責務が混ざっていないか見直すきっかけにする。
- 行数を減らすためだけに、単なる委譲や意味のない分割を増やさないこと。

**根拠**: 読みにくさの原因は行数そのものではなく、責務の混在にある。
行数の上限を守るための分割は、処理の流れを追いにくくする。

---

### V. 単一責任原則（SRP）

クラス・関数・モジュールはそれぞれ **1つの責務のみ**
を持たなければならない（MUST）。

- Discord のイベントハンドリングはアダプター層（`adapters/discord/`）に閉じること。
- Twitter API との通信は `src/fxtwitter/`・`src/vxtwitter/` と、それらが使う
  `infrastructure/http/` に閉じること。取得結果の `Tweet` への変換は `adapters/twitter/` が担う。
- Core 層（`core/`）は外部ライブラリに依存してはならない（MUST NOT）。
  同じリポジトリの共有パッケージ `@rx-twitter/shared` は使ってよい。
- ファイル名はその責務を端的に表すこと（例: `TweetProcessor.ts`, `ComponentsV2Builder.ts`）。

**根拠**: SRP への違反は変更影響範囲を拡大し、テスト設計を困難にする。
Discord Bot では Discord イベント処理・Twitter API 通信・ビジネスロジックが
密結合しやすいため、境界を明確にコンスティテューションで定義する。

---

## 技術スタック

| 役割                 | 技術                                        |
| -------------------- | ------------------------------------------- |
| 言語                 | TypeScript（strict モード必須）             |
| ランタイム           | Node.js                                     |
| ビルド               | tsc                                         |
| 実行（開発）         | tsx                                         |
| テスト               | Vitest（unit / integration / e2e）          |
| リント               | oxlint                                      |
| フォーマット         | oxfmt                                       |
| Discord クライアント | discord.js v14                              |
| 外部 Twitter API     | vxTwitter / fxTwitter（フォールバック構成） |
| ストレージ           | Redis（チャンネル設定・返信ログ・BAN など） |
| ロギング             | Winston + winston-daily-rotate-file         |
| コンテナ             | Docker + Docker Compose                     |
| パッケージ管理       | npm workspaces（`packages/*`）              |
| ダッシュボード       | Astro.js（別リポジトリ）                    |

**制約**:

- `any` 型の使用を禁止する（MUST NOT）。型推論が困難な場合は `unknown` +
  型ガードを使うこと。
- Core 層から Node.js 固有の API（`fs`・`net` 等）を直接呼び出してはならない（MUST NOT）。
  Infrastructure 層のモジュールを介すること。
- Redis クライアントはアプリケーション起動時に1度だけ初期化すること。
- 外部 API（vxTwitter / fxTwitter）へのリクエストは、生成クライアントが使う `orvalFetch` を
  必ず介すること（ADR 0001）。

---

## コード品質ゲート

すべての PR はマージ前に以下のゲートをパスしなければならない（MUST）:

1. **Lint**: `npm run lint` が警告・エラーともにゼロで通過すること。
2. **型チェック**: `npm run compile:test` と `npm run compile:tests` がエラーなしで通過すること。
3. **ビルド**: `npm run build` と `npm run verify:dist` が正常に完了すること。
4. **テスト**: `npm run test:coverage` と、Redis を使う結合・E2E テストがすべて通過すること。
   カバレッジは CI が Codecov へ送信する。
5. **責務の確認**: 関数・クラスの責務が混ざっていないこと、Core / Adapter / Infrastructure の
   境界を越えていないことを、レビュアーが確認すること。

フォーマット（oxfmt）はコミット時に lint-staged が適用する。

---

## ガバナンス

このコンスティテューションは他のすべての開発プラクティスに優先する。\
修正を行う場合は以下の手順を踏むこと:

1. 変更内容と理由を PR の説明に明記する。
2. `CONSTITUTION_VERSION`
   をセマンティックバージョニングに従ってインクリメントする。
3. `LAST_AMENDED_DATE` を更新する。
4. 依存するテンプレート（plan / spec /
   tasks）への影響を確認し、必要なら同時更新する。

すべてのコードレビューにおいて、レビュアーはコンスティテューションへの準拠を確認する責任を持つ。

---

**バージョン**: 2.0.1 | **批准日**: 2026-04-05 | **最終修正日**: 2026-12-27
