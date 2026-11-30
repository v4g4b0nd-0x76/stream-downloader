#!/bin/sh
# Stream Save remote installer for the standalone CLI/TUI binary.
#
# Downloads the latest (or a pinned) release archive, unpacks it, and installs
# `stream-save` plus the bundled `yt-dlp` into PREFIX.
#
# Usage:
#   curl -fsSL https://github.com/v4g4b0nd-0x76/browser-video-downloader/releases/latest/download/install.sh | sh
#   wget -qO- https://github.com/v4g4b0nd-0x76/browser-video-downloader/releases/latest/download/install.sh | sh
#
# Environment:
#   PREFIX               install directory (default: ~/.local/bin)
#   STREAM_SAVE_VERSION  release to install, e.g. 0.3.2 or v0.3.2 (default: latest)
set -eu

REPO="v4g4b0nd-0x76/browser-video-downloader"
VERSION="${STREAM_SAVE_VERSION:-latest}"
PREFIX="${PREFIX:-$HOME/.local/bin}"

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

say "Stream Save installer"

command -v uname >/dev/null 2>&1 || die "uname not found"
command -v tar >/dev/null 2>&1 || die "tar not found; install tar to unpack the release"

os=$(uname -s)
arch=$(uname -m)

case "$os" in
  Linux) os=linux ;;
  Darwin) os=macos ;;
  *) die "unsupported operating system: $os" ;;
esac

case "$arch" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) die "unsupported CPU architecture: $arch" ;;
esac

target="$os-$arch"

case "$target" in
  linux-x64) archive="stream-save-linux-x64.tar.gz" ;;
  *)
    die "no prebuilt binary for $target.
Prebuilt releases target Linux x64 (Windows x64 ships as a .zip).
Build from source instead (Node 20+):
  npm run build:binary
  ./scripts/install-binary.sh
Or run the Docker image: docker run -it --rm stream-save --tui"
    ;;
esac

if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fL --retry 3 --connect-timeout 15 -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -O "$2" "$1"; }
else
  die "need curl or wget to download the release"
fi

if [ "$VERSION" = "latest" ]; then
  base="https://github.com/$REPO/releases/latest/download"
else
  case "$VERSION" in
    v*) tag="$VERSION" ;;
    *) tag="v$VERSION" ;;
  esac
  base="https://github.com/$REPO/releases/download/$tag"
fi
url="$base/$archive"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/stream-save.XXXXXX") || die "could not create a temp directory"
trap 'rm -rf "$tmp"' 0 1 2 15

say "Downloading $archive ..."
fetch "$url" "$tmp/$archive" || die "download failed: $url"

say "Unpacking ..."
tar -xzf "$tmp/$archive" -C "$tmp" || die "could not extract $archive"

if [ -f "$tmp/install-binary.sh" ]; then
  PREFIX="$PREFIX" sh "$tmp/install-binary.sh"
else
  mkdir -p "$PREFIX"
  for name in stream-save yt-dlp; do
    if [ -f "$tmp/$name" ]; then
      cp "$tmp/$name" "$PREFIX/$name"
      chmod +x "$PREFIX/$name"
      say "installed $PREFIX/$name"
    fi
  done
fi

say ""
if command -v stream-save >/dev/null 2>&1; then
  say "stream-save is ready: $(command -v stream-save)"
  say "Run \"stream-save --tui\" (interactive) or \"stream-save --help\"."
else
  say "Installed to $PREFIX, which is not on your PATH yet. Add it:"
  say "  export PATH=\"$PREFIX:\$PATH\""
  say "Then run \"stream-save --tui\"."
fi
