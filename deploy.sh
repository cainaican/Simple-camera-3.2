#!/usr/bin/env bash
# ============================================================
# Деплой Night Watch Monitor на прод-сервер
#  1. Код (git) — коммиты, пуш ветки adapt
#  2. Видео + HLS-потоки — rsync поверх, как и раньше
#  3. nginx: MIME для .m3u8/.ts + Cache-Control
# ============================================================
set -euo pipefail

SERVER="root@185.251.91.104"
REMOTE_DIR="/var/www/camera"
BRANCH="adapt"
SSH_KEY="$HOME/.ssh/id_ed25519"
SSH_OPTS="-i $SSH_KEY"
RSYNC_SSH="ssh -i $SSH_KEY"

log() { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }

# ---- 1. Код ----
log "Пуш кода (ветка $BRANCH)"
git add -A
git status --short
echo "Коммит-сообщение: ${1:-deploy: adaptive HLS streaming}"
git commit -m "${1:-deploy: adaptive HLS streaming}" || true
git push origin "$BRANCH"

# ---- 2. Видео + HLS (не в git) ----
log "Заливка видео и HLS-потоков"
rsync -avz --progress -e "$RSYNC_SSH" videos/ "$SERVER:$REMOTE_DIR/videos/"

# ---- 3. Код на сервере ----
log "git pull на сервере"
ssh $SSH_OPTS "$SERVER" "cd $REMOTE_DIR && git pull origin $BRANCH && chown camera:camera $REMOTE_DIR/chat.db && systemctl restart camera || true"

# ---- 4. nginx MIME ----
log "Проверка MIME для HLS в nginx"
ssh $SSH_OPTS "$SERVER" '
  if ! grep -q "m3u8" /etc/nginx/mime.types; then
    sed -i "/video\/mp2t/a\\    application/vnd.apple.mpegurl m3u8;" /etc/nginx/mime.types || true
  fi
  grep -c "m3u8" /etc/nginx/mime.types && echo "m3u8 MIME: ok"
  nginx -t && systemctl reload nginx
'

log "Готово. Проверка: curl -sI https://185-251-91-104.sslip.io/videos/hls/cam1/desktop/master.m3u8"
