#!/bin/bash
# Isolated-display wrapper: Xvfb :99 + private D-Bus (no system notification
# daemon -> Chrome renders its own notification popup). Nothing from the real
# desktop (:0) appears in recordings/screenshots.
set -u
export PATH=$PATH:$HOME/.nvm/versions/node/v22.22.3/bin
EVID=/home/code/github/contributions/pr-210406-evidence
MODE=${1:-full}

Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp &
XVFB_PID=$!
sleep 1
export DISPLAY=:99
eval "$(dbus-launch --sh-syntax)"
export DBUS_SESSION_BUS_ADDRESS

FFMPEG_PID=""
if [ "$MODE" = full ]; then
  ffmpeg -y -f x11grab -video_size 1920x1080 -framerate 12 -i :99 \
    -c:v libx264 -preset veryfast -crf 28 -pix_fmt yuv420p \
    "$EVID/trusted-fixed-recording.mp4" > /tmp/ffmpeg-trusted.log 2>&1 &
  FFMPEG_PID=$!
  sleep 1
fi

ARM=fixed PROBE=$([ "$MODE" = probe ] && echo 1 || echo 0) \
  node "$EVID/trusted-click-proof.mjs"
FIXED_EXIT=$?

if [ "$MODE" = full ]; then
  ARM=old node "$EVID/trusted-click-proof.mjs"
  OLD_EXIT=$?
  sleep 1
  [ -n "$FFMPEG_PID" ] && kill -INT "$FFMPEG_PID" && wait "$FFMPEG_PID" 2>/dev/null
  echo "FIXED_EXIT=$FIXED_EXIT OLD_EXIT=$OLD_EXIT"
fi

kill "$XVFB_PID" 2>/dev/null
[ -n "$DBUS_SESSION_BUS_PID" ] && kill "$DBUS_SESSION_BUS_PID" 2>/dev/null
exit 0