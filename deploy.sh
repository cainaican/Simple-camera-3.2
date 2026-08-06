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
rsync -avz --progress videos/ "$SERVER:$REMOTE_DIR/videos/"

# ---- 3. Код на сервере ----
log "git pull на сервере"
ssh "$SERVER" "cd $REMOTE_DIR && git pull origin $BRANCH && systemctl restart camera || true"

# ---- 4. nginx MIME ----
log "Проверка MIME для HLS в nginx"
ssh "$SERVER" '
  CONF=$(grep -rl "m3u8" /etc/nginx/mime.types 2>/dev/null && echo ok || echo missing)
  echo "mime.types m3u8: $CONF"
  if ! grep -q "m3u8" /etc/nginx/mime.types; then
    sed -i "/video\/mp2t/a\\    application/vnd.apple.mpegurl m3u8;" /etc/nginx/mime.types || true
  fi
  nginx -t && systemctl reload nginx
'

log "Готово. Проверка: curl -sI https://185-251-91-104.sslip.io/videos/hls/cam1/desktop/master.m3u8"
