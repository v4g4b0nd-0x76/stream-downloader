#!/usr/bin/env bash
# Install the Stream Save yt-dlp Native Messaging Host for Google Chrome, Brave, Chromium, Edge, and Mozilla Firefox.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_NAME="com.stream_save.ytdlp"

if [[ ! -f "${ROOT}/scripts/ytdlp-host.sh" ]] || [[ ! -f "${ROOT}/scripts/ytdlp-host.py" ]]; then
  echo "Error: Host scripts not found in ${ROOT}/scripts"
  exit 1
fi

chmod +x "${ROOT}/scripts/ytdlp-host.sh"
chmod +x "${ROOT}/scripts/ytdlp-host.py"

# On macOS, apps like Chrome cannot execute files inside ~/Documents or ~/Desktop due to Apple TCC sandbox policies.
# Install the host scripts into ~/Library/Application Support/StreamSave (macOS) or ~/.local/share/stream-save (Linux).
if [[ "$(uname -s)" == "Darwin" ]]; then
  INSTALL_DIR="$HOME/Library/Application Support/StreamSave"
else
  INSTALL_DIR="$HOME/.local/share/stream-save"
fi

mkdir -p "$INSTALL_DIR"
cp "${ROOT}/scripts/ytdlp-host.sh" "${ROOT}/scripts/ytdlp-host.py" "$INSTALL_DIR/"
chmod +x "$INSTALL_DIR/ytdlp-host.sh" "$INSTALL_DIR/ytdlp-host.py"
INSTALLED_ENTRYPOINT="${INSTALL_DIR}/ytdlp-host.sh"

# Target directories on macOS and Linux
CHROMIUM_DIRS=(
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
  "$HOME/.config/google-chrome/NativeMessagingHosts"
  "$HOME/.config/chromium/NativeMessagingHosts"
  "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  "$HOME/.config/microsoft-edge/NativeMessagingHosts"
)

MOZILLA_DIRS=(
  "$HOME/Library/Application Support/Mozilla/NativeMessagingHosts"
  "$HOME/.mozilla/native-messaging-hosts"
)

# Known Chromium extension IDs
KNOWN_IDS=(
  "odimjbgdeimdjlppdibjpbhjmmgaonfi"
  "kbihlnnchjjbkcgfjaemboojdlfhbfnn"
  "bnbbacbmplnkkilchpimojiemhbmhicj"
  "fpmflakdiinilnbineilnmmhjchfjmmc"
  "dajgngbogmmklhbckangeneakkancaml"
)

# Optional extension ID argument (if provided)
EXT_ID="${1:-}"
if [[ -n "$EXT_ID" ]]; then
  KNOWN_IDS+=("$EXT_ID")
fi

# Build allowed_origins JSON array with unique entries (bash 3.2 compatible)
ORIGINS_JSON="["
FIRST=1
for id in "${KNOWN_IDS[@]}"; do
  if [[ -n "$id" ]]; then
    if [[ $FIRST -eq 1 ]]; then
      ORIGINS_JSON="${ORIGINS_JSON}\"chrome-extension://${id}/\""
      FIRST=0
    else
      ORIGINS_JSON="${ORIGINS_JSON}, \"chrome-extension://${id}/\""
    fi
  fi
done
ORIGINS_JSON="${ORIGINS_JSON}]"

# Temporary Chromium manifest
cat <<EOF > /tmp/${HOST_NAME}.chromium.json
{
  "name": "${HOST_NAME}",
  "description": "Stream Save yt-dlp Native Bridge",
  "path": "${INSTALLED_ENTRYPOINT}",
  "type": "stdio",
  "allowed_origins": ${ORIGINS_JSON}
}
EOF

# Temporary Mozilla Firefox manifest
cat <<EOF > /tmp/${HOST_NAME}.mozilla.json
{
  "name": "${HOST_NAME}",
  "description": "Stream Save yt-dlp Native Bridge",
  "path": "${INSTALLED_ENTRYPOINT}",
  "type": "stdio",
  "allowed_extensions": [
    "browser-video-downloader@local"
  ]
}
EOF

INSTALLED_COUNT=0

# Install Chromium manifests
for d in "${CHROMIUM_DIRS[@]}"; do
  PARENT="$(dirname "$d")"
  if [[ -d "$PARENT" ]]; then
    mkdir -p "$d"
    cp "/tmp/${HOST_NAME}.chromium.json" "$d/${HOST_NAME}.json"
    echo "✓ Installed Chromium native host manifest: $d/${HOST_NAME}.json"
    INSTALLED_COUNT=$((INSTALLED_COUNT + 1))
  fi
done

# Install Mozilla Firefox manifests
for d in "${MOZILLA_DIRS[@]}"; do
  PARENT="$(dirname "$d")"
  if [[ -d "$PARENT" ]]; then
    mkdir -p "$d"
    cp "/tmp/${HOST_NAME}.mozilla.json" "$d/${HOST_NAME}.json"
    echo "✓ Installed Firefox native host manifest: $d/${HOST_NAME}.json"
    INSTALLED_COUNT=$((INSTALLED_COUNT + 1))
  fi
done

rm -f "/tmp/${HOST_NAME}.chromium.json" "/tmp/${HOST_NAME}.mozilla.json"

echo
echo "Native Messaging Host registered successfully in ${INSTALLED_COUNT} browser directories."
echo "Entrypoint: $INSTALLED_ENTRYPOINT"
if [[ -z "$EXT_ID" ]]; then
  echo "Tip: If your unpacked extension ID differs, run './scripts/install-host.sh <YOUR_EXTENSION_ID>'."
fi
