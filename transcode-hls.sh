#!/usr/bin/env bash
# ============================================================
# Генерация HLS-адаптивных потоков (YouTube-style) для камер
#
# Desktop: 360p / 720p / 1080p (1080p — только из raw/)
# Mobile:  240p / 480p
#
# Выход:   videos/hls/<cam>/desktop|mobile/{master.m3u8,seg_*.ts}
# Источники:
#   raw/camN.*        — исходники высокого качества (опционально)
#   videos/desktop/*  — текущие десктопные версии (360p/720p)
#   videos/mobile/*   — текущие мобильные версии (240p)
#
# Запуск:  ./transcode-hls.sh            (все камеры, последовательно)
#          ./transcode-hls.sh --cam cam1  (только одна камера)
# ============================================================

set -euo pipefail

SEG_SEC=4
FPS=24
GOP=$((SEG_SEC * FPS))

RAW_DIR="raw"
SRC_DESKTOP="videos/desktop"
SRC_MOBILE="videos/mobile"
OUT_DIR="videos/hls"

CAMS=(
  "cam1_viemsofi"
  "cam2_melanin"
  "cam3_obscure"
  "cam4_sili_acke"
  "cam5_melanin"
)

ONLY_CAM=""
for arg in "$@"; do
  case "$arg" in
    --cam) ONLY_CAM="${2:-}" ;;
  esac
done

# ---- Утилиты -------------------------------------------------

log() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }

# Номер камеры из имени (cam3_obscure -> 3)
cam_number() { local c="$1"; c="${c#cam}"; echo "${c%%_*}"; }

# Полное имя камеры по номеру или части имени (cam3 | cam3_obscure -> cam3_obscure)
resolve_full() {
  local q="$1" c
  for c in "${CAMS[@]}"; do
    if [ "$c" = "$q" ] || [ "$(cam_number "$c")" = "$q" ]; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

# Файл по номеру и типу: cam_number -> videos/<type>/camN_*_<type>.mp4
find_src() {
  local n="$1" type="$2" dir f
  if [ "$type" = desktop ]; then dir="$SRC_DESKTOP"; else dir="$SRC_MOBILE"; fi
  for f in "$dir"/cam${n}_*_${type}.mp4; do
    [ -f "$f" ] && { echo "$f"; return 0; }
  done
  return 1
}

# Пропорциональная ширина для заданной высоты (чётная, как у scale=-2)
scale_width() {
  local src="$1" height="$2" dims
  local w h
  dims="$(ffprobe -v error -select_streams v:0 \
    -show_entries stream=width,height -of csv=p=0 "$src")"
  w="${dims%%,*}"
  h="${dims##*,}"
  local scaled=$((w * height / h))
  if (( scaled % 2 != 0 )); then scaled=$((scaled - 1)); fi
  echo "$scaled"
}

# Поиск raw-исходника по номеру камеры
find_raw() {
  local n cam
  cam="$1"
  n="$(cam_number "$cam")"
  for f in "$RAW_DIR"/"cam${n}".* "$RAW_DIR"/"${cam}".*; do
    [ -f "$f" ] && { echo "$f"; return 0; }
  done
  return 1
}

# Один уровень качества → HLS-плейлист + сегменты
encode_level() {
  local src="$1" outdir="$2" height="$3" br_k="$4"
  local width level_file

  width="$(scale_width "$src" "$height")"
  level_file="$outdir/level_${height}.m3u8"
  printf '  [%sp] %sx%s @ %s kbps <- %s\n' "$height" "$width" "$height" "$br_k" "$(basename "$src")" >&2

  ffmpeg -y -hide_banner -loglevel error -i "$src" \
    -vf "scale=${width}:${height}" \
    -c:v libx264 -preset veryfast -tune film \
    -b:v "${br_k}k" -maxrate "$((br_k * 120 / 100))k" -bufsize "$((br_k * 2))k" \
    -g "$GOP" -keyint_min "$GOP" -sc_threshold 0 \
    -an \
    -hls_time "$SEG_SEC" -hls_playlist_type vod \
    -hls_flags independent_segments \
    -hls_segment_filename "$outdir/seg_${height}_%03d.ts" \
    "$level_file"

  # Плата за -an: hls.js всё равно ждёт аудио — заглушки не нужны,
  # фрагменты без аудиодорожки проигрываются штатно.
  echo "$width $height"
}

# Master-плейлист из списка "уровень:высота:ширина:битрейт"
write_master() {
  local outdir="$1" type="$2"; shift 2
  local master="$outdir/master.m3u8"
  {
    echo "#EXTM3U"
    echo "#EXT-X-VERSION:3"
    while [ "$#" -gt 0 ]; do
      local name height width br
      name="$1"; height="$2"; width="$3"; br="$4"; shift 4
      echo "#EXT-X-STREAM-INF:BANDWIDTH=${br}000,RESOLUTION=${width}x${height}"
      echo "level_${name}.m3u8"
    done
  } > "$master"
  log "  master.m3u8 ($type): $(wc -l < "$master") строк"
}

# ---- Основной конвейер для одной камеры -----------------------

process_cam() {
  local cam
  cam="$(resolve_full "$1")" || { log "Неизвестная камера: $1"; return 1; }
  local src_desktop src_mobile
  src_desktop="$(find_src "$(cam_number "$cam")" desktop)" || true
  src_mobile="$(find_src "$(cam_number "$cam")" mobile)" || true
  local raw out_desktop out_mobile w h

  [ -f "$src_desktop" ] || { log "SKIP ${cam}: нет $src_desktop"; return 0; }
  [ -f "$src_mobile" ] || { log "SKIP ${cam}: нет $src_mobile"; return 0; }

  out_desktop="$OUT_DIR/$cam/desktop"
  out_mobile="$OUT_DIR/$cam/mobile"
  mkdir -p "$out_desktop" "$out_mobile"

  log "Обработка $cam"

  # ---- Desktop: 360p + 720p из текущего файла ----
  read -r w h <<<"$(encode_level "$src_desktop" "$out_desktop" 360 600)"
  write_master "$out_desktop" "desktop" \
    "360" 360 "$w" 600
  read -r w h <<<"$(encode_level "$src_desktop" "$out_desktop" 720 1800)"
  write_master "$out_desktop" "desktop" \
    "360" 360 "$(scale_width "$src_desktop" 360)" 600 \
    "720" 720 "$w" 1800

  # ---- Desktop: 1080p из raw, если есть ----
  if raw="$(find_raw "$cam")"; then
    log "  найден raw: $raw"
    read -r w h <<<"$(encode_level "$raw" "$out_desktop" 1080 4500)"
    write_master "$out_desktop" "desktop" \
      "360" 360 "$(scale_width "$src_desktop" 360)" 600 \
      "720" 720 "$(scale_width "$src_desktop" 720)" 1800 \
      "1080" 1080 "$w" 4500
  else
    log "  raw для $cam не найден — только 360p/720p"
  fi

  # ---- Mobile: 240p из текущего мобильного + 480p из десктопного ----
  read -r w h <<<"$(encode_level "$src_mobile" "$out_mobile" 240 350)"
  write_master "$out_mobile" "mobile" \
    "240" 240 "$w" 350
  read -r w h <<<"$(encode_level "$src_desktop" "$out_mobile" 480 1000)"
  write_master "$out_mobile" "mobile" \
    "240" 240 "$(scale_width "$src_mobile" 240)" 350 \
    "480" 480 "$w" 1000
}

# ---- Запуск ---------------------------------------------------

mkdir -p "$OUT_DIR"

if [ -n "$ONLY_CAM" ]; then
  process_cam "$ONLY_CAM"
else
  for cam in "${CAMS[@]}"; do
    process_cam "$cam"
  done
fi

log "Готово. HLS-потоки в $OUT_DIR"
du -sh "$OUT_DIR" 2>/dev/null || true
