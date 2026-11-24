# CLI / TUI

`stream-save` is the terminal front-end for the shared engine. It accepts direct
HLS/progressive links, YouTube URLs, and Spotify URLs, lets you pick a quality or
bitrate, and shows live progress.

## Requirements

- Node.js 18 or newer.
- For YouTube: `yt-dlp`, `ffmpeg`, and a JavaScript runtime (`deno`, `bun`, or
  `node`) on `PATH`. yt-dlp needs the runtime for YouTube signature/n challenges;
  the native bridge detects it and passes `--js-runtimes`.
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

## Send to Telegram

For YouTube videos and playlists, the TUI asks where the result should go:

```text
Action
  1. Download locally
  2. Send to @MegaSaverBot  no local save
Select [1]: 2

→ Telegram handoff
  YouTube video
  Link copied to clipboard.
  Press send in the @MegaSaverBot chat. No file is saved locally.
```

Non-interactive:

```bash
stream-save https://www.youtube.com/watch?v=... --telegram
```

The CLI copies the page link, opens [@MegaSaverBot](https://t.me/MegaSaverBot),
and prints the deep link. Telegram does not send the draft automatically: press
send if the chat is prefilled, otherwise paste the copied link and send. The bot
downloads server-side and delivers the file in Telegram, so nothing is saved
locally.

Only YouTube video/playlist links are offered by the CLI handoff. MegaSaverBot
supports YouTube, Instagram, TikTok and Pinterest; Spotify and direct HLS/media
URLs are rejected. Fully automatic delivery would need your own Telegram
bot/server, because a terminal client cannot message a third-party bot as you.

## YouTube chapters

For a single YouTube video, the CLI fetches metadata and offers chapter downloads
when timestamps are present:

```text
Chapters (2)
  1. Download the whole video
  2. Download 2 chapters separately  separate files
Select [1]: 2

→ Chapter 1/2 · Intro
[████████████████████] 100% · ...
✔ Saved Chaptered Video - 00-00-00 - Intro.mp4
```

Each chapter is downloaded as an independent yt-dlp section and saved as:

```text
<video> - HH-MM-SS - <chapter>.<ext>
```

Use official YouTube chapters or timestamp lines in the description. At least two
timestamps are required. Accurate cuts use ffmpeg; the native host adds
`--force-keyframes-at-cuts`.

The CLI fetches metadata first, so a video that is region-blocked cannot expose
chapters or download sections. Use `--proxy`, a VPN, or the Telegram handoff in
that case.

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

# YouTube chapters
stream-save https://www.youtube.com/watch?v=... \
  --chapters --format mp3 --out-dir ~/Downloads --yes

stream-save https://www.youtube.com/watch?v=... \
  --chapter 3 --format mp4 --out-dir ~/Downloads --yes

# Send a YouTube page to @MegaSaverBot instead of saving locally
stream-save https://www.youtube.com/watch?v=... --telegram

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
| `--telegram` | Send a YouTube page link to @MegaSaverBot instead of downloading |
| `--chapters` | Download every detected YouTube chapter separately |
| `--chapter <n>` | Download only chapter number `n` (1-based) |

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

Use `--json` for a machine-readable source descriptor, `--json --download` for a
download result, or `--json --telegram` for the Telegram handoff result. Progress
and warnings stay on stderr.

## Limitations

- HLS assembly currently returns a Blob; very large captures use memory.
- No transcoding: TS stays TS unless the stream is fMP4; progressive files keep
  their source container.
- DRM/SAMPLE-AES streams are rejected.
- YouTube/Spotify downloads require their native tools; the CLI does not bundle
  yt-dlp, ffmpeg, or spotDL.
- The Telegram handoff is manual and YouTube-only; direct HLS/media and Spotify
  URLs are rejected. No local file is produced for a Telegram handoff.
- Chapter downloads are YouTube-video-only. The CLI must fetch yt-dlp metadata
  first, so a region-blocked video cannot expose chapters.

## Troubleshooting

- `FileNotFoundError` for `youtube-cookies.txt` during audio conversion: yt-dlp
  is reading a bad `--cookies` path from `~/.config/yt-dlp/config`. Fix the path
  or remove the line. The native bridge now warns about missing cookie paths.
- `KeyError('INNERTUBE_CONTEXT')`, “Only images are available”, or “Requested
  format is not available”: update yt-dlp and ensure `deno`, `bun`, or `node` is
  on `PATH`. The native bridge auto-detects the runtime; `native` status shows
  `js node`/`js deno`. Update spotDL’s yt-dlp with
  `pipx runpip spotdl install -U yt-dlp`.
- YouTube blocked or SSL EOF: pass `--proxy` or use a VPN. SOCKS5 spotDL needs
  `pipx inject spotdl pysocks`.
- `Video unavailable`, `claimed content`, or `blocked it`: the rights holder has
  blocked the video for your region. This is not a chapter-detection bug; yt-dlp
  cannot read metadata or sections. Use `--proxy`/a VPN in another region,
  `--telegram` so the bot’s network can try, or choose another video.
- Spotify 401/rootlist: private playlist; enable `--user-auth` and complete the
  Spotify login prompt.
- 256 kbps: provide `--cookies` with a YouTube Music Premium cookies file.
