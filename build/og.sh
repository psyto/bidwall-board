#!/bin/sh
# Renders site/og.html (1200×630) into site/og.png, the preview image X and others show for a
# link to the board. Needs Chrome or Chromium; serves site/ on a local port while it renders.
set -eu
PORT=${PORT:-8788}
CHROME=${CHROME:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")}
python3 -m http.server -d site "$PORT" >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
sleep 1
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1200,630 --virtual-time-budget=30000 \
  --screenshot="$PWD/site/og.png" "http://localhost:$PORT/og.html" >/dev/null 2>&1
ls -l site/og.png
