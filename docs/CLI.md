# CLI / TUI

`stream-save` is the terminal front-end for the shared engine. It accepts direct
HLS/progressive links, YouTube URLs, and Spotify URLs, lets you pick a quality or
bitrate, and shows live progress.

## Requirements

- Node.js 18 or newer.
- For YouTube: `yt-dlp` and `ffmpeg` on `PATH`.
- For Spotify: `spotdl` and `ffmpeg`. For SOCKS5, also
  `pipx inject spotdl pysocks`.
- No npm dependencies are required for the CLI itself.

Run from the repository:

```bash
npm run cli -- <url>
# or
node bin/stream-save.js <url>
```

Optional global command:

```bash
npm link
stream-save <url>
```

## Inspect a link

```bash
stream-save https://cdn.example/master.m3u8 --list
stream-save https://cdn.example/master.m3u8 --json
```

Example:

```
HLS master · Aurora
https://cdn.example/master.m3u8

#   quality                  bitrate      size
 1  1080p                    5.2 Mbps    —
 2  720p                     2.8 Mbps    —
 3  480p                     1.4 Mbps    —

formats   mp4, ts, m4a, auto
```

`--json` prints the complete source descriptor, including quality IDs (variant
URLs) for automation.

## Interactive TUI

```bash
stream-save https://cdn.example/master.m3u8
```

```
  STREAM SAVE  engine

  HLS master · HLS stream
  https://cdn.example/master.m3u8

Quality
  1. 1080p  5.2 Mbps  1920x1080
  2. 720p  2.8 Mbps  1280x720
Select [1]: 1

Format
  1. MP4 (video)
  2. MPEG-TS
  3. M4A (audio)
  4. AUTO
Select [1]: 2

  duration 4s · estimated 2.5 MB at 5.2 Mbps
Download to ./HLS stream.ts? [Y/n] y

→ Preparing HLS download…
[████████████████████] 100% · 2/2 · Complete · 2 segments (60 B)
✔ Saved 60 B
./HLS stream.ts
```

The final path is written to stdout; the UI and progress go to stderr, so
output can be piped safely.

## Non-interactive downloads

```bash
# HLS
stream-save https://cdn.example/master.m3u8 \
  --quality 720p --format mp4 --out ./movie.mp4 --yes

# Progressive
stream-save https://cdn.example/clip.mp4 --out ./clip.mp4 --yes

# YouTube video
stream-save https://www.youtube.com/watch?v=... \
  --quality 1080p --format mp4 --out-dir ~/Downloads --yes

# YouTube playlist
stream-save https://www.youtube.com/playlist?list=... \
  --quality 720p --format mp4 --out-dir ~/Downloads --yes

# Spotify playlist/album/artist/track
stream-save https://open.spotify.com/playlist/... \
  --format mp3 --bitrate 128k --out-dir ~/Downloads --yes
```

Options:

| Option | Meaning |
| --- | --- |
| `-q, --quality <id/#/label>` | HLS variant or YouTube quality |
| `-f, --format <format>` | `mp4`, `ts`, `m4a`, `mp3`, source extension |
| `-b, --bitrate <128k/256k/auto>` | Spotify bitrate |
| `-o, --out <path>` | Output file, or directory for direct media |
| `--out-dir <dir>` | Output directory for YouTube/Spotify (and direct media if no `--out`) |
| `--cookies <file>` | YouTube Music Premium cookies for spotDL 256k |
| `--user-auth` | spotDL Spotify login for private playlists |
| `--proxy <url>` | Proxy for YouTube/Spotify native downloads |
| `--playlist` / `--no-playlist` | Force a YouTube list or a single video |
| `--referer <url>` | Referer header for direct HLS/media requests |
| `--concurrency <n>` | HLS segment concurrency |
| `--retries <n>` | HLS segment retries |
| `-y, --yes` | Skip the confirmation prompt |
| `--no-tui` | Do not prompt; use flags/defaults |
| `--list` / `--json` | Inspect only |
| `--download` | Download after `--list`/`--json` |

For YouTube/Spotify, the native tools choose filenames from the title. `--out`
contributes its containing directory; use `--out-dir` to be explicit.

## Spotify notes

- 256 kbps is only offered when `--cookies` is set.
- Private/user playlists need `--user-auth`; complete the Spotify login prompt.
- `spotDL` needs YouTube access. If YouTube is blocked, pass `--proxy` or use a
  system VPN. For SOCKS5, `pipx inject spotdl pysocks`.
- `--proxy` applies to YouTube/Spotify native jobs. Direct HLS/media requests use
  Node/system networking.
- Spotify Radio has no public URL; use a playlist or artist page.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success / inspection only |
| `1` | Error |
| `130` | Cancelled with Ctrl+C |

## Scripting

```bash
path=$(stream-save https://cdn.example/master.m3u8 \
  --quality 1 --format ts --out ./capture.ts --yes --no-tui)
echo "saved to $path"
```

Use `--json` for a machine-readable source descriptor, or `--json --download`
for a machine-readable result. Progress and warnings stay on stderr.

## Limitations

- HLS assembly currently returns a Blob; very large captures use memory.
- No transcoding: TS stays TS unless the stream is fMP4; progressive files keep
  their source container.
- DRM/SAMPLE-AES streams are rejected.
- YouTube/Spotify downloads require their native tools; the CLI does not bundle
  yt-dlp, ffmpeg, or spotDL.

## Troubleshooting

- `FileNotFoundError` for `youtube-cookies.txt` during audio conversion: yt-dlp
  is reading a bad `--cookies` path from `~/.config/yt-dlp/config`. Fix the path
  or remove the line. The native bridge now warns about missing cookie paths.
- YouTube blocked or SSL EOF: pass `--proxy` or use a VPN. SOCKS5 spotDL needs
  `pipx inject spotdl pysocks`.
- Spotify 401/rootlist: private playlist; enable `--user-auth` and complete the
  Spotify login prompt.
- 256 kbps: provide `--cookies` with a YouTube Music Premium cookies file.
