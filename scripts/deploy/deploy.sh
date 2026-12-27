#!/bin/bash
# TwitterRX デプロイスクリプト
# adnanh/webhook から実行される（command-working-directory: $COMPOSE_DIR）

set -euo pipefail

LOG_FILE="/var/log/twitterrx-deploy.log"

# 以降の出力をすべてログファイルに記録
exec >> "$LOG_FILE" 2>&1

echo "[$(date '+%Y-%m-%d %H:%M:%S')] ===== Deploy started ====="

docker compose pull
docker compose up -d --force-recreate --remove-orphans

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Deploy completed"
docker compose ps

# 名前の外れた古いイメージを、直前の 1 つ（切り戻し用）だけ残して削除する。
# このリポジトリのイメージだけを対象にし、使用中のものは docker rmi が拒否する。
# 掃除に失敗しても、デプロイ自体は成功として扱う。
IMAGE_REPO="ghcr.io/rx-twitter/rx-twitter"

cleanup_old_images() {
  docker images --filter dangling=true --filter "reference=$IMAGE_REPO" --format '{{.CreatedAt}}|{{.ID}}' |
    sort -r | tail -n +2 | cut -d'|' -f2 | xargs -r docker rmi
}

cleanup_old_images || echo "[$(date '+%Y-%m-%d %H:%M:%S')] Image cleanup failed (ignored)"
