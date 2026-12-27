# AGENTS.md — TwitterRX (discord-twitter-embed-rx)

## プロジェクト概要

- Discord Bot。Twitter/X の URL を検出し、vxTwitter/FxTwitter API から内容を取得して Embed 展開する。
- TypeScript モノレポ (npm workspaces: `packages/*`)。
- Dashboard (Web UI) は別リポジトリ [`rx-twitter/rx-twitter-dashboard`](https://github.com/rx-twitter/rx-twitter-dashboard) で管理する。このリポジトリには含まれない。

## 技術スタック

| 項目                 | 技術                        |
| -------------------- | --------------------------- |
| ランタイム           | Node.js 24+                 |
| 言語                 | TypeScript (ES2022, strict) |
| Bot フレームワーク   | discord.js v14              |
| キャッシュ / Pub/Sub | Redis 8 (node-redis)        |
| テスト               | Vitest                      |
| Lint / Format        | oxlint / oxfmt              |
| パッケージ管理       | npm workspaces              |

## 外部 API 仕様

Bot は以下の外部 API からツイート情報を取得する。型定義・実装時は各仕様書を参照すること。

| API                       | ベースURL                                                   | 仕様書                                                                 |
| ------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| FxTwitter (FxEmbed)       | `https://api.fxtwitter.com/2/status/{id}`                   | [docs.fxembed.com/api/twitter/](https://docs.fxembed.com/api/twitter/) |
| VxTwitter (BetterTwitFix) | `https://api.vxtwitter.com/{screen_name}/status/{tweet_id}` | [docs/vxtwitter_api.md](./docs/vxtwitter_api.md)                       |

## ディレクトリ構成

```
src/
├── adapters/           # 外部サービスとの接続
│   ├── discord/        #   イベントのハンドラ、返信の組み立てと送信
│   └── twitter/        #   ツイートの取得と Tweet への変換
├── config/             # アプリ設定 (config.ts, env.ts)
├── core/               # ビジネスロジック（依存性なし）
│   ├── models/         #   Tweet 型定義 (ADT)
│   └── services/       #   TweetProcessor, MediaHandler, ChannelConfigService
├── fxtwitter/          # FxTwitter API クライアント
├── infrastructure/     # 外部リソース実装
│   ├── db/             #   redisClient と各 Repository
│   ├── filesystem/     #   FileManager
│   ├── http/           #   HttpClient, HealthServer, VideoDownloader
│   └── stream/         #   AnnouncementStreamConsumer
├── utils/              # ロガー
├── vxtwitter/          # VxTwitter API クライアント
├── composition.ts      # Composition Root（依存の組み立て）
└── index.ts            # エントリポイント（イベントの登録、起動と終了）
tests/
├── unit/               # 単体テスト（モック使用）
├── integration/        # 結合テスト（実 Redis / 実 API を使うものは明示フラグでオプトイン）
├── e2e/                # Bot の主要フローを通すテスト（Discord と fetch のみ差し替え）
└── fixtures/           # テストフィクスチャ
packages/
└── shared/             # Bot・Dashboard 共通パッケージ @twitterrx/shared
```

## アーキテクチャ原則

### レイヤー構造（Clean Architecture 的）

```
[Core] ← [Application/Adapters] ← [Infrastructure] ← [External]
```

- **Core** (`src/core/`): ビジネスロジック。外部依存ゼロ。Pure TypeScript。
- **Adapters** (`src/adapters/`): Core と外部の橋渡し。インターフェース定義＋実装。
- **Infrastructure** (`src/infrastructure/`): 外部リソース (Redis, HTTP, FS) の具体的実装。
- **Composition Root** (`src/composition.ts`): 全依存性を手動で注入する。読み込むだけでは接続も起動もしない。
- **Entry Point** (`src/index.ts`): 環境の読み込み、イベントの登録、起動と終了だけを行う。

### 依存性注入パターン

```typescript
// コンストラクタインジェクションが基本
const redis = createRedisClient(env.redisUrl);
const repository = new RedisChannelConfigRepository(redis);
const service = new ChannelConfigService(repository, env.fallbackPolicies);

// 組み立ては createApp にまとめ、本番と E2E の両方から使う
const app = createApp({ redis, client /* ... */ });
```

**ルール**: DI ワイヤリングは `src/composition.ts` で行う。Redis と Discord のクライアントのように起動と終了を伴うものだけ、`src/index.ts` で作って渡す。それ以外のファイルで new による依存解決をしない（ADR 0011）。

## 設計のルール

原則どうしがぶつかったら KISS を優先する。

### 責務の分け方

DDD、Clean Architecture、Onion Architecture、Hexagonal Architecture などの形式を機械的に適用しない。基本的な分割は次の粒度で十分とする。

- Route: HTTP リクエストの処理、入力検証、レスポンスへの変換
- Service: アプリケーション固有の処理、業務ルール、複数の依存関係を用いた処理の実行
- Repository: DB アクセスと永続化
- Entity: アプリケーションが扱うデータと、必要に応じてそのデータ固有の振る舞い
- Client: 外部サービスとの通信

このリポジトリでは次の場所が対応する。

| 粒度 | 場所 |
| --- | --- |
| Route | `src/adapters/discord/` のハンドラ、`src/infrastructure/http/HealthServer.ts` |
| Service | `src/core/services/` |
| Repository | `src/infrastructure/db/` |
| Entity | `src/core/models/` |
| Client | `src/adapters/twitter/`、`src/fxtwitter/`、`src/vxtwitter/`、`src/infrastructure/http/` の `HttpClient` と `VideoDownloader` |

守ること:

- Entity はクラスでなくてもよい。型、オブジェクト、関数で自然に表現できるならそれを使う
- Route やイベントハンドラ、定期実行の入口にアプリケーションロジックを直接書かない
- Repository にアプリケーション固有の判断や外部 API との通信を持たせない
- Service は Web フレームワークの Context、HTTP レスポンス、UI フレームワークに依存しない
- 関連する処理は近くに置き、異なる理由で変更される処理は分ける
- コードの行数、ファイル数、クラス数、レイヤー数を設計品質の指標にしない

### 再利用しやすい関数

- 1 つの関数は 1 つのことだけをする。名前で説明しきれなければ分ける
- 必要な値は引数で受け取り、結果は戻り値で返す。グローバル変数や隠れた状態に頼らない
- 計算や判断は純粋関数にし、通信、保存、送信などの副作用と分ける
- 引数のオブジェクトや配列は変更せず、新しい値を返す
- 関数には必要な値だけを渡す。設定全体や巨大なオブジェクトを渡さない
- 1 ファイルには 1 つの責務だけを置く

### DI（依存性の注入）

注入のしかた:

- 原則として、依存関係はコンストラクタまたはファクトリ関数の引数で明示的に注入する
- 対象は Repository、Service、外部 API や AI モデルの Client、お知らせの送信先、時刻、乱数など
- テスト時に外部依存を差し替えられる構造にする。同じ入力、時刻、乱数なら同じ結果になるようにする
- 差し替える理由のない純粋関数や標準ライブラリは、注入せずそのまま使う

Composition Root:

- Repository、Service、Client などのインスタンス生成と依存関係の組み立ては、Composition Root に集約する
- Composition Root は `src/composition.ts` に置き、アプリの起動処理（`src/index.ts`）から呼ぶ。どちらにも業務ロジックは書かない

禁止すること:

- Service の内部で Repository や Client を生成する
- モジュールスコープに可変なグローバルインスタンスを置く
- Service Locator を使う
- DI Container をアプリ全体に持ち回る
- 不要な Decorator や Reflection に依存する

DI フレームワーク:

- 手動 DI から始める。明確な必要性がない限り、フレームワークは導入しない
- 必要になったら、手動 DI で何に困っているかを示して利用者に提案し、合意を得てから導入する

インターフェース（差し替えのための抽象を指す。データの型を `interface` で書く規約とは別）:

- 外部システムとの境界や、テストでの依存関係の差し替えなど、具体的な目的がある場合に限って定義する
- すべてのクラスに対応するインターフェースを機械的に作らない
- 定義するときは、使う側に必要な操作だけを含める

### DRY

- 同じ知識やルールは 1 か所だけで定義する。規約上の制限値、設定値、データの型は特に守る
- 書く前に、同じ役割の関数が既にないか検索する
- 見た目が似ているだけで、変更される理由が違うコードは共通化しない
- 共通化のためにフラグ引数や分岐が増えるなら、分けたままにする

### KISS

- 今の仕様を満たす、いちばん単純な方法を選ぶ
- 標準ライブラリで無理なく書けるなら、依存を増やさない
- 深い入れ子は早期 return で減らす。技巧的な短さより読みやすさを選ぶ
- 使われなくなったコードは、コメントアウトせず削除する

### 避ける実装

- 抽象化のための抽象化
- 過剰なインターフェース分割
- 不必要な UseCase、Interactor、Handler、Facade、Manager の多重化
- BaseService、BaseRepository などの汎用基底クラス
- 独自の DI Container、ORM、HTTP Client フレームワーク
- CQRS、Event Sourcing、独自 Event Bus の先行導入
- 実装上の責務と一致しないレイヤー分割
- 単なる処理の委譲に終始する中間層
- 循環依存
- 巨大な Service や画面コンポーネント
- 雑多な処理を集約した utils や helpers
- 不必要な Barrel Export
- 過剰な設定項目
- 将来の拡張を理由とした未使用コード
- 将来の認証機能に備えた先行実装
- エラーを握り潰す処理
- 一時的な回避策を恒久的な実装として残すこと

## 品質ゲート（必須）

以下のゲートをすべて通過した状態でなければコミット・マージしてはならない。

| ゲート      | コマンド                              | 内容                                                                                          |
| ----------- | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Lint**    | `npm run lint` (oxlint)               | `src/` および `tests/` 以下の全 TypeScript を oxlint でチェック。警告・エラーともにゼロ必須。 |
| **Compile** | `npm run compile:test` (tsc --noEmit) | TypeScript コンパイルエラーゼロ。パスエイリアス `#/` の解決も含む。                           |
| **Build**   | `npm run build`                       | 本番ビルドが正常に完了すること（clean → shared ビルド → tsc）。                   |

実装・変更を行ったら、作業完了前に必ず `npm run lint` (`oxlint src/ tests/`) と `npm run compile:test` (`tsc --noEmit`) を実行し、通過を確認する。

### コミット前の未使用import確認

`npm run lint` 通過後、未使用 import 等の修正可能な警告（oxlint の `no-unused-vars` / `prefer-import-type` 等）が検出された場合、以下の手順で対応する：

1. **影響範囲の確認**: 該当の import が副作用目的（`import "module"` 形式）でないか、型だけの import で安全に削除できるかを確認する。
   - 型のみの import → `import type` に変更すれば安全
   - 純粋な未使用 import → 削除して安全
   - `import "side-effect-module"` 形式 → 削除不可、そのまま維持
2. **ユーザーへの確認**: 安全と判断した場合、ユーザーに「未使用 import を修正しますか？」と聞き、承諾を得てから `npx oxlint --fix-suggestions src/` を実行する。
   - `--fix-suggestions` を使う理由: 未使用 import の削除はプログラムの振る舞いを変える可能性がある修正（suggestion）に分類されるため、通常の `--fix` ではなく `--fix-suggestions` が必要。
   - 代替: `--fix-dangerously` でも削除可能だが、より攻撃的な修正も含むので `--fix-suggestions` を推奨。
3. **再チェック**: 修正後、再度 `npm run lint` と `npm run compile:test` を実行し、問題がないことを確認する。

```bash
# 未使用 import 等の検出のみ
npx oxlint -D no-unused-vars src/

# ユーザー確認後、自動修正
npx oxlint --fix-suggestions src/
```

## コミットメッセージ規約

コミットメッセージは **Conventional Commits** に従うこと。

```
<type>(<scope>): <description>
```

| type       | 使用場面                         |
| ---------- | -------------------------------- |
| `feat`     | 新機能                           |
| `fix`      | バグ修正                         |
| `chore`    | ビルド・タスク・依存関係         |
| `docs`     | ドキュメントのみの変更           |
| `refactor` | リファクタリング（動作変更なし） |
| `test`     | テストの追加・修正               |
| `style`    | フォーマットのみ（動作変更なし） |
| `ci`       | CI 設定の変更                    |
| `perf`     | パフォーマンス改善               |
| `revert`   | 変更の打ち消し                   |

scope は省略可能。description は日本語でも英語でもよいが、簡潔に変更内容を表すこと。

**例:**

- `feat(dashboard): チャンネル設定画面を追加`
- `fix: vxTwitter API のタイムアウト処理を修正`
- `docs: AGENTS.md にコミット規約を追加`
- `refactor(core): TweetProcessor の判定ロジックを整理`

この規約に違反するコミットは amend または rebase で修正すること。

## コーディング規約

### 全般

- 言語: 日本語（README / コメント / コミットメッセージ）、ただし既存の英文コメントは翻訳しない。
- 命名: `camelCase`（変数/関数）、`PascalCase`（クラス/型/インターフェース）、`UPPER_CASE`（enum 値/定数）。
- 型定義は `interface` 優先。`type` は Union 型など interface で表現できない場合のみ。
- ファイル名: `PascalCase.ts`（クラス/コンポーネント）、`camelCase.ts`（関数/ユーティリティ）。
- モジュール解決: `NodeNext`。相対 import には **`.js` を明示**する（指す先は `.ts` だが、ESM の仕様どおり出力後のファイル名で書く）。ディレクトリ import は使えないため `./foo/index.js` と書く。
- パスエイリアス: `#/` → `./src/`。Node の subpath imports（`package.json` の `imports`）で実行時に解決するため、ビルド後処理は不要。宣言は 2 箇所に分かれている点に注意。

  | 宣言 | 対象 | 用途 |
  | --- | --- | --- |
  | `tsconfig.json` の `paths` | `#/*` → `./src/*` | コンパイル時（tsc） |
  | `package.json` の `imports` | `#/*` → `./dist/*` | 実行時（Node） |
  | `vitest.config.ts` の `alias` | `#` → `./src` | テスト時（Vite） |

  片方だけ書き換えると型検査は通って実行時に落ちる。`npm run verify:dist` がビルド成果物側で検査する。

### 非同期処理

- `async/await` 一貫使用。生の `.then()` / `.catch()` は禁止。
- エラーハンドリングは try-catch で明示的に行い、logger にスタックトレースを含める。
- Graceful shutdown 必須: SIGINT/SIGTERM で Redis → Discord Client の順にクローズ。

### テスト

- **t-wada スタイルの TDD**: 実装と同時に型チェック + テストで動作検証。
- テスト配置: `tests/unit/` に src と同じディレクトリ構造で配置。
- モック: 外部依存 (Redis, Discord, HTTP) はテスト用の Mock クラスを使用。
- テストランナー: Vitest（globals: true, sourceMap 対応）。
- カバレッジ: vitest --coverage（v8 provider）。
- 外部 API レスポンスの fixture: `tests/fixtures/fxtwitter/` に実 API の payload をそのまま置く。手書きモックだけではスキーマの思い込みをテストしてしまう。
- 上流 API のドリフト検知: 保存済み fixture は自スキーマの回帰しか守れないため、実 API を叩くテストを `tests/integration/` に置く（`fxtwitterContract.test.ts` はスキーマの契約、`twitter-api.test.ts` は取得とフォールバックの振る舞い）。ネットワーク依存で不安定なので既定は skip、`RUN_LIVE_API_TESTS=1` でオプトインする。CI では実行しない（外部都合で PR が落ちないようにするため）。

  ```bash
  RUN_LIVE_API_TESTS=1 npx vitest run tests/integration/fxtwitterContract.test.ts
  ```

- 実 Redis を要するテスト: `describe.skipIf(!RUN)` で `RUN_REDIS_INTEGRATION=1` のときだけ実行する。CI では `integration-redis` ジョブが Redis サービス付きで `tests/integration` をディレクトリ指定で実行する（`RUN_LIVE_API_TESTS` は立てないので実 API のテストは skipped のまま残る）。

  ```bash
  docker run -d --rm --name twrx-test-redis -p 6390:6379 redis:8.12.2-alpine
  RUN_REDIS_INTEGRATION=1 REDIS_URL=redis://127.0.0.1:6390 \
    npx vitest run tests/integration/channel-config.test.ts
  docker rm -f twrx-test-redis
  ```

  被験体（Repository 等）と同じ Redis 接続（コンストラクタに渡した `redis`）でテストデータを書くこと。別クライアントを立てて書き込むと「書いたのに読めない」状態を作り込み、結合を検証できない。

- **未実行を成功扱いにしない**: 依存が無いときに `if (!available) return;` で早期 return すると、テストが緑のまま何も検証しない。依存の有無は `skipIf` で表明し、実行されなかったことがレポートに `skipped` として残るようにする。

- `tests/integration/` と `tests/e2e/` に置くテストは**必ずいずれかのフラグでゲートする**。ゲートの無いテストを置くと、通常の `test` ジョブ（`npm run test:coverage`）が外部依存を巻き込んで不安定になる。外部依存の要らないテストは `tests/unit/` に置く。

- E2E（`tests/e2e/`）は Bot の主要フロー（メッセージ受信 → URL 判定 → 取得 → 表示の組み立て → 送信）を通す。差し替えるのは **Discord と `fetch` の 2 箇所だけ**で、Core / Adapter は本物を動かす。外部 API を `ITwitterAdapter` ごと差し替えると単体テストと守備範囲が重なるため、`fetch` 層で差し替える。詳細は `tests/e2e/README.md` と ADR 0007。

  ```bash
  RUN_REDIS_INTEGRATION=1 REDIS_URL=redis://127.0.0.1:6390 npm run test:e2e
  ```

- **テストが噛んでいるか確かめてからコミットする**: 新しく書いたテストは、本番コードを一時的に壊して狙ったテストが落ちることを確認する。通ったことより、壊したときに落ちることのほうが情報量が多い。

- **外部の実リソースを指すアサーションは、消えても気づけない**: 実在する URL のサイズや内容に依存するテストは、対象が消えた後もエラーページの応答で緑を返しうる（#607 で実例があった）。実 API を叩くテストは「取得できること・スキーマに適合すること」に留め、特定リソースの中身の値には依存させない。

### Redis キー命名規則

```
app:<domain>:<id>:<field>
```

例:

- `app:guild:{guildId}:joined` — 参加フラグ
- `app:guild:{guildId}:channels` — チャンネルキャッシュ
- `app:config:{guildId}:{channelId}` — チャンネル設定

### エラーハンドリング

- logger.error には structured metadata を含める（`{ error: ..., context: ... }`）。
- 起動時の致命的エラーは `throw new Error(...)`。runtime のエラーは catch して logger に記録、ボットは継続。
- 外部 API (vxTwitter/FxTwitter) のエラーはフォールバック可能にする（片方が落ちてももう片方でリトライ）。

## 注意点 / 制約

- `packages/shared/` は Dashboard との共通コード。Bot 側の変更時は Dashboard 互換性に注意。
- Dashboard の変更は別リポジトリで行う。両方にまたがる変更は、それぞれのリポジトリに Issue / PR を立てて相互にリンクする。
- compose.yml は開発用、compose.yml.example は本番デプロイ用（GHCR）。
- `.config/` ディレクトリにアプリ設定ファイル。
