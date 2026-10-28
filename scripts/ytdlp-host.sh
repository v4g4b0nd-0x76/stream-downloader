#!/bin/bash
echo "[$(date '+%Y-%m-%d %H:%M:%S')] ytdlp-host.sh started with args: $*" >> /tmp/stream_save_debug.log 2>&1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
export PYTHONUNBUFFERED=1

if [[ -x "/opt/homebrew/bin/python3" ]]; then
  PYTHON_BIN="/opt/homebrew/bin/python3"
elif [[ -x "/usr/local/bin/python3" ]]; then
  PYTHON_BIN="/usr/local/bin/python3"
else
  PYTHON_BIN="$(which python3 2>/dev/null || echo "/usr/bin/python3")"
fi

DIR="$(cd "$(dirname "$0")" && pwd)"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] launching $PYTHON_BIN -u $DIR/ytdlp-host.py" >> /tmp/stream_save_debug.log 2>&1
exec "$PYTHON_BIN" -u "$DIR/ytdlp-host.py" "$@"
