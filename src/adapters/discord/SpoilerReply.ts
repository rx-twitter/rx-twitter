import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  type ButtonInteraction,
  ButtonStyle,
  ComponentType,
  type EmbedBuilder,
  type Guild,
  type Message,
} from "discord.js";

import type { TweetMedia } from "#/core/models/Tweet.js";
import logger from "#/utils/logger.js";

import type { VideoAttachments } from "./VideoAttachments.js";

/**
 * スポイラー展開ボタンの待ち受け時間
 * RedisReplyLogger の既定 TTL（24時間）と尺度を揃える
 */
const SPOILER_BUTTON_TTL_MS = 24 * 60 * 60 * 1000;

const NO_PING = { repliedUser: false };

/** ボタンを押した人にだけ見せる内容 */
export interface SpoilerContent {
  embeds: EmbedBuilder[];
  media: TweetMedia[];
  guild: Guild | null;
}

const buildButton = (messageId: string, label: string, style: ButtonStyle): ButtonBuilder =>
  new ButtonBuilder().setCustomId(`reveal_spoiler_${messageId}`).setLabel(label).setStyle(style);

const toRow = (button: ButtonBuilder): ActionRowBuilder<ButtonBuilder> =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(button);

/**
 * v1 のスポイラー。内容を隠したまま返信し、ボタンを押した人にだけ見せる
 */
export class SpoilerReply {
  constructor(private readonly videoAttachments: VideoAttachments) {}

  /** 内容の代わりに返信する、ボタン付きの案内 */
  buildPrompt(messageId: string) {
    return {
      content: "これはネタバレです",
      components: [toRow(buildButton(messageId, "ネタバレを見る", ButtonStyle.Primary))],
    };
  }

  /**
   * ボタンが押されるのを待つ
   *
   * 待ち受けは返信メッセージ単位の collector で行う（ADR 0004）。
   * グローバルな interactionCreate リスナーは解除経路がなく、
   * spoiler 投稿のたびに積み上がるため使わない（#550）。
   */
  listen(prompt: Message, messageId: string, content: SpoilerContent): void {
    const collector = prompt.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: SPOILER_BUTTON_TTL_MS,
    });
    collector.on("collect", (interaction) => this.reveal(interaction, content));
    collector.on("end", () => this.expire(prompt, messageId));
  }

  private async reveal(interaction: ButtonInteraction, { embeds, media, guild }: SpoilerContent): Promise<void> {
    // 動画のダウンロードに時間がかかるため、先に応答だけ返す
    await interaction.deferReply({ ephemeral: true });

    try {
      await this.videoAttachments.withVideos(media, guild, async ({ files, tooLarge, failed }) => {
        // 失敗した動画も URL で示す。含めないと、添付にもリンクにも現れず消える
        const urls = [...tooLarge, ...failed].map((video) => video.url);
        await interaction.editReply({
          content: urls.length > 0 ? `ファイルサイズが大きいためURLで表示:\n${urls.join("\n")}` : undefined,
          embeds,
          files: files.map((file) => new AttachmentBuilder(file.path, { name: file.name })),
          allowedMentions: NO_PING,
        });
      });
    } catch (error) {
      logger.error("Error revealing spoiler", { error: error instanceof Error ? error.message : String(error) });
      await interaction.editReply({
        content: "コンテンツの取得に失敗しました。",
        embeds,
        allowedMentions: NO_PING,
      });
    }
  }

  /** 待ち受け終了後はボタンを押せないため、期限切れと分かる表示に置き換える */
  private async expire(prompt: Message, messageId: string): Promise<void> {
    try {
      const button = buildButton(messageId, "表示期限が切れました", ButtonStyle.Secondary).setDisabled(true);
      await prompt.edit({ components: [toRow(button)] });
    } catch (error) {
      // メッセージが既に削除されている場合など。表示の後始末なので続ける
      logger.debug("Failed to disable expired spoiler button", {
        messageId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
