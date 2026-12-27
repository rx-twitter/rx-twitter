# アーキテクチャ設計

このプロジェクトは**軽量レイヤードアーキテクチャ**を採用しています。

## システム全体構成

```
┌───────────────────────────────────────────────┐
│                   Discord                      │
└──────────┬────────────────────────┬────────────┘
           │ メッセージ受信          │ Embed 返信
           ▼                        ▲
┌──────────────────────────────────────────────┐
│              Bot (Node.js)                    │
│  index.ts ── 起動・終了とイベントの登録        │
│  composition.ts ── 全レイヤーを組み立て        │
│                                               │
│  ┌─────────┐  ┌──────────┐  ┌──────────────┐ │
│  │ Core 層  │←│Adapter 層│←│Infrastructure│ │
│  └─────────┘  └──────────┘  └──────────────┘ │
└──────────┬────────────────────────────────────┘
           │ Pub/Sub・キャッシュ・設定
           ▼
┌──────────────────┐    ┌─────────────────────┐
│   Redis 8        │◄───│  Dashboard (Astro)   │
│  (キャッシュ/     │    │  SQLite + Drizzle    │
│   Pub/Sub)       │    │  Discord OAuth2      │
└──────────────────┘    └─────────────────────┘
```

### コンポーネント間通信

| 経路                    | プロトコル | 用途                                           |
| ----------------------- | ---------- | ---------------------------------------------- |
| Bot ↔ Redis             | redis://   | 設定キャッシュ、Pub/Sub 更新通知、リプライログ |
| Dashboard → Redis       | redis://   | 設定書き込み、バージョンハートビート           |
| Dashboard → SQLite      | file://    | 設定の永続化（Source of Truth）                |
| Bot ← Redis ← Dashboard | Pub/Sub    | 設定変更のリアルタイム反映                     |

## Bot ソース構造

```
src/
├── index.ts                          # エントリーポイント（イベントの登録、起動と終了）
├── composition.ts                    # Composition Root（依存の組み立て）
├── config/
│   ├── config.ts                     # config.yml の読み込み
│   ├── env.ts                        # 環境変数の読み込みと既定値
│   └── fallbackPolicy.ts             # フォールバック方針の解釈
├── core/                             # コア層（ビジネスロジック）
│   ├── models/                      # Tweet、お知らせ、BAN、ギルド、返信ログの型
│   └── services/
│       ├── TweetProcessor.ts        # URL 抽出・スポイラー判定
│       ├── MediaHandler.ts          # メディア分類・フィルタリング
│       ├── ChannelConfigService.ts  # チャンネル許可判定・フォールバック
│       ├── ArticlePostService.ts    # 記事と共有元ポストの対応
│       ├── BanService.ts            # ユーザーとギルドの BAN
│       └── AnnouncementService.ts   # お知らせの配信
├── adapters/                         # アダプター層
│   ├── discord/
│   │   ├── MessageHandler.ts        # メッセージの受付と進行
│   │   ├── TweetReplySender.ts      # 返信の送信と記録
│   │   ├── SpoilerReply.ts          # v1 のスポイラーのボタン
│   │   ├── VideoAttachments.ts      # v1 で添付する動画の準備と後始末
│   │   ├── ComponentsV2Builder.ts   # v2 の表示の組み立て
│   │   ├── EmbedBuilder.ts          # v1 の Embed の組み立て
│   │   ├── TranslationInteractionHandler.ts  # 翻訳ボタンと言語メニュー
│   │   ├── MessageDeleteHandler.ts  # 元メッセージの削除に合わせた返信の削除
│   │   ├── GuildHandler.ts          # 参加・退出とチャンネル一覧の更新
│   │   ├── OwnerCommandHandler.ts   # オーナーの管理コマンド
│   │   ├── AnnouncementDelivery.ts  # お知らせの配信先の決定と結果の通知
│   │   ├── DiscordAnnouncementSender.ts      # お知らせの送信
│   │   └── PresenceUpdater.ts       # ステータス表示
│   └── twitter/
│       ├── TweetFetcher.ts          # 取得のインターフェース
│       ├── TwitterAdapter.ts        # 統合アダプター（フォールバック）
│       ├── VxTwitterAdapter.ts      # vxTwitter からの取得
│       ├── FxTwitterAdapter.ts      # FxTwitter からの取得
│       ├── vxTweetMapper.ts         # vxTwitter の応答 → Tweet
│       └── fxTweetMapper.ts         # FxTwitter の応答 → Tweet
├── infrastructure/                   # インフラ層
│   ├── db/
│   │   ├── redisClient.ts           # Redis クライアントの生成と接続
│   │   ├── RedisChannelConfigRepository.ts  # 設定の取得 + キャッシュ + Pub/Sub
│   │   └── Redis*.ts                # ギルド、BAN、記事、お知らせ、返信ログ
│   ├── stream/
│   │   └── AnnouncementStreamConsumer.ts    # お知らせの受信（Redis Streams）
│   ├── http/
│   │   ├── HttpClient.ts            # ファイルサイズの取得
│   │   ├── VideoDownloader.ts       # 動画ダウンロード
│   │   ├── HealthServer.ts          # ヘルスチェック
│   │   └── orvalFetch.ts            # 生成した API クライアントの通信
│   └── filesystem/
│       └── FileManager.ts           # ファイル操作
├── fxtwitter/                        # FxTwitter API クライアント（型とスキーマは自動生成）
├── vxtwitter/                        # vxTwitter API クライアント（型とスキーマは自動生成）
└── utils/
    └── logger.ts                    # Winston ロガー
```

### 共有パッケージ

```
packages/shared/src/
├── index.ts          # Re-exports
├── config.ts         # GuildConfig 型、ConfigResult 型、IChannelConfigRepository インターフェース
└── constants.ts      # Dashboard バージョン共有用定数
```

Bot と Dashboard の間で共有する型定義・インターフェース・定数を管理します。

## レイヤー説明

### 1. Core 層（ビジネスロジック）

**責務**: ビジネスルールとドメイン知識を表現。外部ライブラリに依存しない。

| クラス                 | 役割                                             |
| ---------------------- | ------------------------------------------------ |
| `Tweet`                | ツイートの統一モデル（外部 API の差異を吸収）    |
| `TweetProcessor`       | URL 抽出、スポイラー判定                         |
| `MediaHandler`         | メディアのフィルタリング・分類                   |
| `ChannelConfigService` | チャンネル許可判定、Redis 障害時のフォールバック |

`ChannelConfigService` は `IChannelConfigRepository` の `getConfig` だけに依存し、Redis の実装詳細を知りません。

### 2. Adapter 層（外部システムとの接続）

**責務**: Discord や Twitter API との通信を抽象化。

#### Discord Adapter

| クラス                                    | 役割                                         |
| ----------------------------------------- | -------------------------------------------- |
| `MessageHandler`                          | 受付の判定 → URL 抽出 → ツイート取得の進行   |
| `TweetReplySender`                        | ギルドの設定に応じた返信の送信と記録         |
| `ComponentsV2Builder` / `DiscordEmbedBuilder` | v2 / v1 の表示の組み立て                 |
| `GuildHandler`                            | 参加・退出と、Dashboard に見せるチャンネル一覧 |

#### Twitter Adapter

| クラス・関数                | 役割                                                      |
| --------------------------- | --------------------------------------------------------- |
| `VxTwitterAdapter`          | vxTwitter からの取得とエラー処理                          |
| `FxTwitterAdapter`          | FxTwitter からの取得とエラー処理                          |
| `vxToTweet` / `fxToTweet`   | API レスポンスを `Tweet` に変換する純粋関数               |
| `TwitterAdapter`            | 複数 API の統合（VxTwitter → FxTwitter のフォールバック） |

### 3. Infrastructure 層（技術的詳細）

**責務**: 低レベルな技術的実装を隠蔽。

| クラス                         | 役割                                                               |
| ------------------------------ | ------------------------------------------------------------------ |
| `RedisChannelConfigRepository` | チャンネル設定の取得。LRU キャッシュ + Pub/Sub                     |
| `RedisReplyLogger`             | リプライ記録の Redis 実装                                          |
| `HttpClient`                   | ファイルサイズの取得                                               |
| `VideoDownloader`              | 動画ダウンロード                                                   |
| `FileManager`                  | ファイルシステム操作                                               |

## 依存関係のルール

```
Core 層 ← Adapter 層 ← Infrastructure 層
  ↑          ↑               ↑
  └──────────┴───────────────┘
     composition.ts（DI）
```

- **Core 層**: 他のどの層にも依存しない（`@twitterrx/shared` の型定義のみ参照）
- **Adapter 層**: Core 層のモデル・サービスに依存
- **Infrastructure 層**: Core 層と `@twitterrx/shared` のインターフェースを実装。Adapter 層は参照しない
- **composition.ts**: すべてを組み立てる（Dependency Injection）。`index.ts` と E2E から使う（ADR 0011）

## チャンネル設定のデータフロー

```
Dashboard (Web UI)
    │
    │ saveConfig()
    ▼
┌────────┐    Pub/Sub "config:update"     ┌──────────────────────┐
│ SQLite │──────────────────────────────►│ Redis                 │
│ (SoT)  │        reseed on start        │ app:guild:{id}:config │
└────────┘                                └───────────┬──────────┘
                                                      │
                          ┌───────────────────────────┘
                          │ getConfig()
                          ▼
                ┌─────────────────────────────────┐
                │ RedisChannelConfigRepository     │
                │ ┌─────────────┐                  │
                │ │ LRU キャッシュ │ ← Pub/Sub で   │
                │ │ (in-memory) │   無効化          │
                │ └─────────────┘                  │
                └────────────┬────────────────────┘
                             │
                             ▼
                ┌─────────────────────────┐
                │ ChannelConfigService     │
                │ isChannelAllowed()       │
                │ フォールバック処理         │
                └─────────────────────────┘
```

### フォールバック戦略

| 状態       | 環境変数                    | デフォルト | 挙動                       |
| ---------- | --------------------------- | ---------- | -------------------------- |
| Redis 障害 | `REDIS_DOWN_FALLBACK`       | `allow`    | 全チャンネル許可（可用性優先） |
| 設定未作成 | `CONFIG_NOT_FOUND_FALLBACK` | `allow`    | 全チャンネル許可（導入直後から使える） |

いずれも既定は `allow`。チャンネルを絞る運用者のみ `deny` を明示する。
有効な設定は起動時に `[ChannelConfig] Fallback policy: ...` として INFO ログに出力される。

### 設定の三値型（ConfigResult）

```typescript
type ConfigResult =
  | { kind: "found"; data: GuildConfig } // 設定あり
  | { kind: "not_found" } // 設定なし
  | { kind: "error"; error: Error }; // Redis 障害
```

`ChannelConfigService` はこの三値に応じて分岐し、`error` 時のみフォールバック設定を適用します。

## Dashboard バージョン連携

Bot のステータスに Dashboard の接続状態を表示する仕組みです。

```
Dashboard 起動
    │
    │ writeDashboardVersion()
    ▼
Redis SET "app:dashboard:version" = "1.2.0" (TTL: 300s)
    │
    │ startVersionHeartbeat() ─── 120秒ごとに TTL 延長
    │
Bot (5分ごと)
    │
    │ redis.GET("app:dashboard:version")
    ▼
ステータス: "v2.1.0(Dashboard v1.2.0), 導入サーバー数: N"
         or "v2.1.0(Dashboard 未接続), 導入サーバー数: N"
```

## テスト戦略

### Unit Test

各層を独立してテスト可能：

```typescript
// Core 層のテスト（依存なし）
describe("TweetProcessor", () => {
  it("should extract URLs from text", () => {
    const processor = new TweetProcessor();
    const urls = processor.extractUrls(
      "Check this https://twitter.com/user/status/123",
    );
    expect(urls).toEqual(["https://twitter.com/user/status/123"]);
  });
});

// Adapter 層のテスト（モック使用）
describe("MessageHandler", () => {
  it("should handle tweet URLs", async () => {
    const mockTwitterAdapter = {
      fetchTweet: vi.fn().mockResolvedValue(mockTweet),
    };
    const handler = new MessageHandler({
      processor,
      twitterAdapter: mockTwitterAdapter, // モックを注入
      // ...
    });
  });
});
```

### Integration Test

実際の API を使用したテスト：

```typescript
describe("TwitterAdapter Integration", () => {
  it("should fetch real tweet", async () => {
    const { twitterAdapter } = createTwitterAdapters();
    const tweet = await twitterAdapter.fetchTweet(realTweetUrl);
    expect(tweet).toBeDefined();
  });
});
```

## 拡張性

### 新しい Twitter API の追加

1. `ITwitterAdapter` を実装し、応答から `Tweet` への変換を純粋関数で用意する
2. `composition.ts` の `createTwitterAdapters()` で組み立てる

### 別チャットプラットフォームへの対応

1. `adapters/slack/` などを作成
2. `MessageHandler` と同等のクラスを実装
3. `composition.ts` で組み立て

### ストレージの変更

1. `IChannelConfigRepository` の `getConfig` を実装した新クラスを作成
2. `composition.ts` の組み立てを変更
