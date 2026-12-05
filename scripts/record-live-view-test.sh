#!/usr/bin/env bash
# Films `vscode-test --label copilot-simulation` (Live Changes while a simulated
# coding assistant edits the demo workspace) and writes
# assets/live-view-copilot-test.gif. Linux only; needs Xvfb and ffmpeg.
set -euo pipefail
cd "$(dirname "$0")/.."

DISPLAY_NUM=${DISPLAY_NUM:-:94}
SIZE=1280x720
TRIM=${TRIM:-10}          # seconds of VS Code start-up to drop from the GIF
work=$(mktemp -d)
gif=assets/live-view-copilot-test.gif

npm run build >/dev/null

Xvfb "$DISPLAY_NUM" -screen 0 "${SIZE}x24" -nolisten tcp >/dev/null 2>&1 &
xvfb=$!
trap 'kill "$xvfb" 2>/dev/null || true' EXIT
sleep 2

ffmpeg -y -loglevel error -f x11grab -draw_mouse 0 -framerate 10 -video_size "$SIZE" -i "$DISPLAY_NUM" -c:v ffv1 "$work/film.mkv" &
film=$!
sleep 1

status=0
DISPLAY=$DISPLAY_NUM WAYLAND_DISPLAY= XDG_SESSION_TYPE=x11 npx vscode-test --label copilot-simulation || status=$?

kill -INT "$film" 2>/dev/null || true
wait "$film" 2>/dev/null || true

if [ "$status" -eq 0 ]; then
  ffmpeg -y -loglevel error -ss "$TRIM" -i "$work/film.mkv" -vf "fps=8,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" "$gif"
  echo "$gif ($(du -k "$gif" | cut -f1) KB)"
fi
rm -rf "$work"
exit "$status"
