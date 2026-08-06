#!/usr/bin/env bash
# trim.sh — перекодирование видео с обрезкой начала (desktop + mobile из мастеров).
#
# Usage:
#   ./trim.sh                 — показать текущие тримы
#   ./trim.sh <cam> +<сек>    — добавить N секунд к триму камеры (напр. ./trim.sh 2 +1.3)
#   ./trim.sh <cam> -<сек>    — убавить N секунд
#   ./trim.sh <cam> <сек>     — задать трим напрямую (напр. ./trim.sh 2 12.3)
#   ./trim.sh --all           — перекодировать все камеры
#   ./trim.sh <cam> --deploy  — перекодировать камеру и задеплоить на VPS
#
# Пароль VPS берётся из переменной окружения VPS_PASS (иначе спросит).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

CONF="$SCRIPT_DIR/trims.conf"
VPS_HOST="root@185.251.91.104"
VPS_DIR="/var/www/camera"

CAM_NAMES=(cam1_viemsofi cam2_melanin cam3_obscure cam4_sili_acke cam5_melanin)
TRIMS=(0 0 0 0 0)

if [[ ! -f "$CONF" ]]; then
  cat > "$CONF" <<'EOF'
cam1=0
cam2=12.3
cam3=21.4
cam4=26.35
cam5=16.00
EOF
fi

while IFS='=' read -r k v; do
  [[ "$k" == cam[1-5] ]] && TRIMS[$(( ${k#cam} - 1 ))]=$v
done < "$CONF"

show() {
  echo "Текущие тримы (начало, секунды):"
  for i in 0 1 2 3 4; do
    printf "  cam%s: %sс  (%s)\n" "$((i+1))" "${TRIMS[$i]}" "${CAM_NAMES[$i]}"
  done
}

save() {
  : > "$CONF"
  for i in 0 1 2 3 4; do echo "cam$((i+1))=${TRIMS[$i]}" >> "$CONF"; done
  echo "→ сохранено в trims.conf"
}

set_trim() {
  local cam=$1 val=$2
  local idx=$((cam - 1))
  [[ -n "${CAM_NAMES[$idx]:-}" ]] || { echo "нет камеры cam$cam (1-5)"; exit 1; }

  if [[ "$val" == +* || "$val" == -* ]]; then
    local delta="${val:1}"
    [[ -n "$delta" ]] || { echo "пустой дельта: $val"; exit 1; }
    local cur="${TRIMS[$idx]}"
    local op="+"
    [[ "$val" == -* ]] && op="-"
    val=$(awk -v c="$cur" -v d="$delta" -v o="$op" 'BEGIN{ if (o=="+") printf "%.2f", c+d; else printf "%.2f", c-d }')
  fi

  TRIMS[$idx]=$val
  save
  echo "cam$cam → ${val}с"
}

encode_one() {
  local cam=$1
  local off="${TRIMS[$((cam-1))]}"
  local base="${CAM_NAMES[$((cam-1))]}"
  local master="videos/${base}_mobile.mp4"

  [[ -f "$master" ]] || { echo "мастер не найден: $master"; exit 1; }

  echo "=== cam$cam: trim ${off}s, из $master ==="
  ffmpeg -y -loglevel error -ss "$off" -i "$master" -an \
    -vf "scale='min(iw,1280)':'min(ih,720)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=24" \
    -c:v libx264 -profile:v main -level:v 3.1 -crf 27 -maxrate 2000k -bufsize 4000k -preset faster -pix_fmt yuv420p -movflags +faststart \
    "videos/desktop/${base}_desktop.mp4" &
  ffmpeg -y -loglevel error -ss "$off" -i "$master" -an \
    -vf "scale=-2:240,fps=24" \
    -c:v libx264 -profile:v baseline -level:v 3.0 -crf 26 -preset faster -pix_fmt yuv420p -movflags +faststart \
    "videos/mobile/${base}_mobile.mp4" &
  wait

  local dur
  dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "videos/desktop/${base}_desktop.mp4" 2>/dev/null)
  echo "cam$cam готово, длительность: ${dur}s"
}

encode_all() {
  for i in 1 2 3 4 5; do encode_one "$i"; done
}

get_vps_pass() {
  if [[ -z "${VPS_PASS:-}" ]]; then
    echo -n "Пароль VPS: " >&2
    read -rs VPS_PASS
    echo >&2
  fi
  [[ -n "$VPS_PASS" ]]
}

scp_to_vps() {
  local remote_path=$1 src=$2
  export VPS_PASS
  expect <<EOF >/dev/null 2>&1
set timeout 900
spawn scp -o StrictHostKeyChecking=accept-new "$src" "$VPS_HOST:$remote_path"
expect {
  "password:" { send "\$env(VPS_PASS)\r"; exp_continue }
  eof
}
EOF
}

bump_cache_version() {
  local f="index.html"
  local cur v
  cur=$(grep -oE '\?v=[0-9]+' "$f" | head -1 | grep -oE '[0-9]+')
  if [[ -z "$cur" ]]; then
    v=2
    sed -E 's|(videos/(desktop|mobile)/[a-z0-9_]+\.mp4)|\1?v=2|g' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  else
    v=$((cur + 1))
    sed -E "s|(\?v=)[0-9]+|\1$v|g" "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  fi
  echo "cache-bust: ?v=$v"
}

deploy() {
  local cam=$1 base="${CAM_NAMES[$((cam-1))]}"
  get_vps_pass
  bump_cache_version

  echo "Деплой cam$cam на VPS..."
  scp_to_vps "$VPS_DIR/videos/desktop/" "videos/desktop/${base}_desktop.mp4"
  scp_to_vps "$VPS_DIR/videos/mobile/" "videos/mobile/${base}_mobile.mp4"
  scp_to_vps "$VPS_DIR/" "index.html"
  echo "cam$cam + index.html задеплоены."
}

# ---- CLI ----
case "${1:-}" in
  "")
    show
    ;;
  "--all")
    encode_all
    ;;
  *)
    if [[ "$#" -lt 2 ]]; then
      show
      exit 0
    fi
    cam="${1//[^0-9]/}"
    [[ -n "${CAM_NAMES[$((cam-1))]:-}" ]] || { echo "нет камеры: $1"; exit 1; }

    if [[ "$2" == "--deploy" ]]; then
      encode_one "$cam"
      deploy "$cam"
    else
      set_trim "$cam" "$2"
      encode_one "$cam"
      if [[ "${3:-}" == "--deploy" ]]; then
        deploy "$cam"
      fi
    fi
    ;;
esac
