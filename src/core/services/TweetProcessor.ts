const ARTICLE_URL_REGEX = /https?:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/article\/([0-9]+)/;

/**
 * ツイート処理に関するビジネスロジックを集約
 */
export class TweetProcessor {
  private readonly TWITTER_URL_REGEX = /https:\/\/(?:x|twitter)\.com\/(?:[A-Za-z_0-9]+\/status|i\/article)\/[0-9]+/g;

  /**
   * テキストからツイートURLを抽出する
   * @param text 抽出対象のテキスト
   * @returns 重複を除いたURL配列
   */
  extractUrls(text: string): string[] {
    const matches = text.match(this.TWITTER_URL_REGEX);
    if (!matches) return [];

    // 重複を除去
    return [...new Set(matches)];
  }

  /**
   * 記事本体URLから記事IDを抽出する
   * @param url 記事本体URL
   * @returns 記事ID。記事本体URLでない場合はundefined
   */
  extractArticleId(url: string): string | undefined {
    return extractArticleId(url);
  }

  /**
   * URLリストをスポイラー対象とそうでないものに分類する
   * @param urls URL配列
   * @param content 元のメッセージコンテンツ
   * @returns スポイラー対象とそうでないURLのオブジェクト
   */
  categorizeBySpoiler(
    urls: string[],
    content: string
  ): {
    spoiler: string[];
    normal: string[];
  } {
    const spoiler: string[] = [];
    const normal: string[] = [];

    urls.forEach((url) => {
      // URLがスポイラータグ(||)で囲まれているかチェック
      const escapedUrl = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const spoilerPattern = new RegExp(`\\|\\|\\s*${escapedUrl}(\\?.*?)?(#.*?)?\\s*\\|\\|`);

      if (spoilerPattern.test(content)) {
        spoiler.push(url);
      } else {
        normal.push(url);
      }
    });

    return { spoiler, normal };
  }
}

/**
 * 文字列に含まれる記事本体URLから記事IDを抽出する
 * @param text 記事URLを含む文字列
 * @returns 記事ID。記事URLがない場合はundefined
 */
export function extractArticleId(text: string): string | undefined {
  return ARTICLE_URL_REGEX.exec(text)?.[1];
}
