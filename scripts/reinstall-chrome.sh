#!/usr/bin/env bash
# Reload / reinstall Stream Save as an unpacked Chrome extension.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="${ROOT}/.chrome-ext-profile"
CHROME="${CHROME_BIN:-}"

if [[ -z "$CHROME" ]]; then
  for c in google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "$c" >/dev/null 2>&1; then
      CHROME="$(command -v "$c")"
      break
    fi
  done
fi

if [[ -z "$CHROME" ]]; then
  echo "Chrome/Chromium not found. Install Google Chrome or set CHROME_BIN."
  exit 1
fi

if [[ ! -f "$ROOT/manifest.json" ]]; then
  echo "manifest.json missing in $ROOT"
  exit 1
fi

mkdir -p "$PROFILE"

echo "Extension path: $ROOT"
echo "Dev profile:    $PROFILE"
echo
echo "1) Opening Chrome with this extension loaded…"
echo "2) If it was already installed unpacked elsewhere, open chrome://extensions"
echo "   and click Reload on Browser Video Downloader / Stream Save."
echo

# Dedicated profile keeps --load-extension reliable without touching your main profile.
"$CHROME" \
  --user-data-dir="$PROFILE" \
  --disable-extensions-except="$ROOT" \
  --load-extension="$ROOT" \
  --no-first-run \
  --no-default-browser-check \
  "chrome://extensions" \
  >/dev/null 2>&1 &

# Also open main Chrome extensions page (ignore failure if Chrome is busy).
set +e
"$CHROME" "chrome://extensions" >/dev/null 2>&1 &
set -e

echo "Done. In chrome://extensions:"
echo "  • Developer mode ON"
echo "  • Load unpacked → $ROOT"
echo "  • Or click the reload ⟳ icon if already loaded"
echo
echo "Queue tab: open the popup → Queue (next to Streams)."
echo "History:   finished downloads (last 50)."
