/**
 * テスト用メディアファイルの URL を返す（実際には取得しない）
 *
 * @example
 *   mediaUrl("photo.jpg") // → "https://media.test/photo.jpg"
 */
export const mediaUrl = (filename: string): string => `https://media.test/${filename}`;
