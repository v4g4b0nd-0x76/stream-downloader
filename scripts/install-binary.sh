#!/bin/sh
# Install the Stream Save binary and its bundled yt-dlp.
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix="${PREFIX:-$HOME/.local/bin}"

mkdir -p "$prefix"
for name in stream-save yt-dlp; do
  if [ -f "$here/$name" ]; then
    cp "$here/$name" "$prefix/$name"
    chmod +x "$prefix/$name"
    echo "installed $prefix/$name"
  fi
done

if [ -f "$here/REQUIREMENTS.txt" ]; then
  printf '\n'
  cat "$here/REQUIREMENTS.txt"
fi

case ":$PATH:" in
  *":$prefix:"*) ;;
  *) printf '\nAdd %s to your PATH, e.g.:\n  export PATH="%s:$PATH"\n' "$prefix" "$prefix" ;;
esac

printf '\nRun "stream-save --help" or "stream-save --tui".\n'
