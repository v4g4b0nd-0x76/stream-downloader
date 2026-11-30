# Stream Save — Browser Video Downloader

Chrome and Firefox extension that watches page network activity for HLS (`.m3u8`) playlists, lets you pick quality / format, and downloads the video **entirely in the browser** — no ffmpeg for HLS. YouTube and Spotify use an optional native helper (yt-dlp and spotDL). The same shared engine also powers a dependency-free Node CLI/TUI.

[Usage guide](docs/USAGE.md) · [CLI guide](docs/CLI.md) · [Engine](docs/ENGINE.md) · [Installation](INSTALL.md) · [Troubleshooting](INSTALL.md#troubleshooting)

## Fast install (Linux x64)

Install the CLI/TUI with `yt-dlp` bundled in one command:

```bash
curl -fsSL https://github.com/v4g4b0nd-0x76/stream-downloader/releases/latest/download/install.sh | sh
```

or with `wget`:

```bash
wget -qO- https://github.com/v4g4b0nd-0x76/stream-downloader/releases/latest/download/install.sh | sh
```

It installs `stream-save` and `yt-dlp` to `~/.local/bin`. Set `PREFIX` to change
the destination and `STREAM_SAVE_VERSION` to pin a release:

```bash
curl -fsSL https://github.com/v4g4b0nd-0x76/stream-downloader/releases/latest/download/install.sh | PREFIX="$HOME/bin" STREAM_SAVE_VERSION=0.5.0 sh
```

Then run `stream-save --tui`. Windows users can download
`stream-save-windows-x64.zip` from [releases](https://github.com/v4g4b0nd-0x76/stream-downloader/releases)
and run `install-binary.ps1`. See [Installation](INSTALL.md#quick-install-one-liner)
for requirements.

## Features

- **Paste any link** — a shared platform resolver reads real yt-dlp metadata (title, thumbnail, containers, heights) for YouTube, Vimeo, TikTok, Twitch, SoundCloud, Bandcamp, and hundreds of other sites
- **Cross-platform search** — type a title in the popup, use `--search` in the CLI/TUI, or send a title to the bot to search YouTube, SoundCloud, and site search pages
- **Scan / Reload** — scan the page without reload, or reload once to catch fresh traffic
- **Smart detection** — HLS (`.m3u8` + heuristics), progressive MP4/WebM, DASH (detect-only), DOM/player sources
- **Quality picker** — choose a variant from master playlists (e.g. 1080p · 5.2 Mbps)
- **Size preview** — exact Content-Length for direct files, HLS bandwidth × duration estimates, and Spotify bitrate × duration estimates
- **Full-video HLS** — downloads every VOD segment; live playlists are polled until `#EXT-X-ENDLIST` or a time cap
- **Download queue + history** — popup tabs **Streams | Queue | History** (serial queue, last 50 jobs persisted)
- **Download options** — concurrency, retries, format, filename template, live cap, save-as dialog
- **YouTube video** — downloads video or audio through the optional yt-dlp native host
- **YouTube playlists** — detects playlist pages (and watch pages carrying a `list` param) and downloads every item as MP4 video or MP3 audio, saved as `<title> [NN].<ext>`
- **Playlist/mix track picker** — choose all tracks, ranges, an artist, a title/regex, or a duration window; TUI `T` selector and CLI `--tracks`/`--select-tracks`/`--list-tracks`
- **YouTube chapters** — detects chapters or timestamped descriptions and queues each time range as its own file, with per-chapter and download-all actions
- **Spotify tracks / albums / playlists / artist pages** — detects Spotify pages and downloads through the optional spotDL bridge, with Spotify cover art and tags, MP3/M4A/Opus/FLAC and per-track progress
- **Telegram handoff** — copy a page link and open @MegaSaverBot; the bot downloads server-side and sends the file in Telegram, with no local save
- **Self-hosted Telegram bot** — single-user bot for a VPS or cheap server: token + username allowlist, `/quality`, `/format`, `/version`, Docker image, and standalone binary
- **SOCKS5 / SOCKS4 / HTTP proxy** — optional browser proxy with IP test (gear → options)
- **Parallel segment fetch** — concurrent downloads with retries and cancel support
- **Shared engine + CLI/TUI** — the same engine runs in the extension and in a dependency-free terminal client
- **Standalone release binaries** — Linux x64 and Windows x64 builds with `yt-dlp` bundled

## Supported platforms

Direct HLS/progressive media, YouTube, and Spotify work out of the box. Any URL
yt-dlp supports can be pasted into the popup, CLI, or bot — for example Vimeo,
Dailymotion, Twitch, Rumble, Odysee, Bilibili, SoundCloud, Bandcamp, Mixcloud,
TikTok, Instagram, Facebook, X, Reddit, Pinterest, Threads, and Telegram.
Platform links use a native metadata pass, so the quality menu reflects the
real heights, bitrates, and containers instead of guessed values.

Adult platforms are registered as a separate opt-in category
(**Settings → Detection → Include adult platforms in search**, or `--adult` on
the CLI). DRM services such as Deezer, Tidal, Apple Music, and Amazon Music are
detected but cannot be downloaded. Respect each site's terms and copyright law.

## Screenshots

<p>
  <img src="docs/screenshots/spotify.png" alt="Spotify playlist source card with cover art" width="360">
  <img src="docs/screenshots/queue.png" alt="Download queue with HLS and Spotify jobs" width="360">
</p>

See the [usage guide](docs/USAGE.md) for HLS, YouTube, Spotify, queue, history, and
settings screenshots with step-by-step instructions.

## CLI / TUI

The shared engine is also available from the terminal:

```bash
npm run tui -- https://cdn.example/master.m3u8    # full-screen TUI
npm run cli -- https://cdn.example/master.m3u8    # classic prompt CLI
npm run tui -- https://cdn.example/master.m3u8 --list
npm run tui -- https://vimeo.com/123456789 -q 1080p -f mp4 --out-dir ~/Downloads -y
npm run tui -- --search "lofi mix" -f mp3 --out-dir ~/Downloads -y
npm run tui -- <url> --quality 720p --format mp4 --out ./movie.mp4 --yes
npm run tui -- https://www.youtube.com/watch?v=... --chapters -f mp3 --out-dir ~/Downloads -y
npm run tui -- 'https://music.youtube.com/watch?v=...&list=RDAMVM...' --tracks 'artist:Justice; -title:remix' -y
npm run tui -- 'https://music.youtube.com/watch?v=...&list=RDAMVM...' --select-tracks
npm run tui -- https://a.test/v1 https://b.test/v2 --jobs 2 --out-dir ~/Downloads -y
npm run tui -- --queue nightly.txt --start-at 22:30 --end-at 06:00 -y
npm run tui -- https://www.youtube.com/watch?v=... --telegram
```

`npm run tui` opens the full-screen app and `npm run cli` the classic prompt
flow; the same flags work with both. Standalone binaries (Linux x64 and
Windows x64) with `yt-dlp` bundled are attached to
[releases](https://github.com/v4g4b0nd-0x76/stream-downloader/releases) — see
[standalone binary](INSTALL.md#standalone-binary-github-releases).

It accepts direct HLS/progressive links, YouTube videos/playlists, and Spotify
tracks/albums/playlists/artists. Interactive runs open a **full-screen TUI** —
a queue panel with live per-item progress, format/quality/chapter lists, a
scheduler (`s`), a `/` command palette (`/audio`, `/720`, `/start`, …),
pause/resume (`p`), and vi-style key bindings (`?` shows them all). The classic
prompt CLI is still available with `--cli`; `--no-tui` runs without prompts.
YouTube/Spotify use the same Python native bridge as the extension.

For YouTube, `--telegram` (or the `t` key in the TUI) hands the page link to
@MegaSaverBot instead of downloading locally; the bot delivers the file in
Telegram.

- [CLI guide](docs/CLI.md) — commands, TUI flow, options, examples
- [Engine architecture](docs/ENGINE.md) — shared API, platform adapters, web-server notes

### Docker

The image is Debian slim with Node, ffmpeg, Python, yt-dlp, and spotDL
preinstalled. The entrypoint picks the CLI or TUI from the input:

```bash
docker build -t stream-save .

# No arguments on a TTY → full-screen TUI; otherwise the classic CLI.
docker run -it --rm -v "$PWD/downloads:/downloads" stream-save

# Explicit modes, plus a URL/options shorthand that uses the classic CLI.
docker run -it --rm -v "$PWD/downloads:/downloads" stream-save tui
docker run -it --rm -v "$PWD/downloads:/downloads" stream-save cli "<url>" -q 720p
docker run -it --rm -v "$PWD/downloads:/downloads" stream-save "<url>" --yes

# Shell inside the image (same commands: stream-save cli|tui …).
docker run -it --rm -v "$PWD/downloads:/downloads" stream-save bash
```

Files land in `/downloads`, so mount it. YouTube/Spotify downloads need network
access, and the TUI needs `-it`. With no host mount the file only lives inside
the container. A detached `--background` download dies when its container
exits, so start it from `stream-save bash` inside a container you keep running.

## How downloads work (no ffmpeg)

| HLS segment type | Output | Method |
|------------------|--------|--------|
| **fMP4 / CMAF** (`.m4s` + `EXT-X-MAP`) | `.mp4` | Concatenate init + media segments (valid fragmented MP4) |
| **MPEG-TS** (`.ts`) | `.ts` | Concatenate segments (plays in VLC, mpv, etc.) |

This is the most portable approach: zero native dependencies, works on every OS, and avoids shipping a heavy transmuxer. **AES-128** HLS is decrypted in-browser with Web Crypto (same model as ffmpeg). `SAMPLE-AES` / DRM are not supported. Live playlists without `#EXT-X-ENDLIST` download the currently available snapshot only.

## YouTube videos & playlists (yt-dlp)

HLS and progressive downloads stay fully in-browser. YouTube needs the optional
**yt-dlp native host** (yt-dlp, ffmpeg, and a JavaScript runtime must be installed):

1. Open the popup → gear → **Copy install cmd**, or run:
   ```bash
   ./scripts/install-host.sh <YOUR_EXTENSION_ID>
   ```
2. Click **Check connection** — it should show the yt-dlp version and the detected
   JavaScript runtime (`js node`, `js deno`, or `js bun`).
3. YouTube now requires a supported JavaScript runtime for its signature/n
   challenges. The native host auto-detects `deno`, `bun`, or `node` and passes it to
   yt-dlp. Deno is recommended; Node works. If extraction fails, update yt-dlp
   (`pipx upgrade spotdl` for the spotDL-managed copy, or `sudo yt-dlp -U` for a
   system binary), then reconnect.
4. Open a YouTube playlist (or a watch page with `&list=…`). A **YouTube Playlist**
   card appears with format **MP4 (video)** / **MP3 (audio)** and quality options.
5. Press **Download playlist**. Items are saved to `~/Downloads` as
   `<title> [NN].<ext>` (for example `My Song [03].mp3`), with per-item progress
   on the Queue tab.

Playlist and mix downloads are handled by the dedicated **YouTube Playlist** card.
Single-video cards now always download only the selected video, even when the URL
carries a surrounding `list` or radio parameter.

### YouTube chapters

If a video has official chapters or a timestamped description, the video card lists
them. Use the download icon on one row to queue only that time range, or **Download
all** to queue every chapter as a separate file.

<p><img src="docs/screenshots/youtube-chapters.png" alt="YouTube video card with timestamped chapters and per-chapter download actions" width="360"></p>

Files are saved as `<chapter>.<ext>` — just the chapter title, with no video
title or timestamp — using the format and quality selected in the card.
Accurate cuts use ffmpeg; the host adds
`--force-keyframes-at-cuts`. At least two timestamps are required. This applies to
YouTube videos, not playlists or Spotify. See the
[usage guide](docs/USAGE.md#youtube-chapters).

The CLI detects chapters from yt-dlp metadata and supports
`--chapters` (all) and `--chapter <n>` (one). See the
[CLI guide](docs/CLI.md#youtube-chapters).

## Spotify tracks, albums, playlists & artists (spotDL)

Spotify does not provide downloadable audio through its public API. Stream Save uses
[spotDL](https://github.com/spotDL/spotify-downloader) as an optional local bridge:
spotDL reads Spotify metadata (title, artists, album, cover), matches the audio on
YouTube, downloads it, and embeds the Spotify cover art and tags. **No audio is fetched
from Spotify.**

1. Install spotDL, PySocks (for SOCKS5 proxies), and make sure `ffmpeg` is on your PATH:
   ```bash
   pipx install spotdl
   pipx inject spotdl pysocks
   ```
2. Re-run the native host installer so the bridge picks up spotDL:
   ```bash
   ./scripts/install-host.sh <YOUR_EXTENSION_ID>
   ```
3. Open the popup → gear → **Check connection**. The status should show
   `yt-dlp · spotDL · ffmpeg`.
4. Open a Spotify track, album, playlist, or artist page, then scan the page. A
   Spotify card appears with the cover image, title, and type.
5. Pick a format (MP3 / M4A / Opus / FLAC) and bitrate, then press **Download**.
   Queue progress reports the current track and `X/Y` completion.

Notes:

- **spotDL needs YouTube access for matching.** If YouTube or YouTube Music is blocked
  on your network, enable a proxy that can reach YouTube in Settings → Network, or use
  a system VPN. For SOCKS5 proxies, install PySocks with
  `pipx inject spotdl pysocks`. HTTP(S) proxies usually work without extra packages.
- **256 kbps is only offered when a YouTube Music Premium cookies file is configured.**
  Set it in Settings → Native bridge; otherwise 128 kbps and Match source are used.
- **Private/user playlists** can return a 401 rootlist error. Enable **Use Spotify
  account for private playlists** in Settings → Native bridge, complete the spotDL
  login prompt, and retry. Public playlists work out of the box.
- The **currently playing track** is detected as a separate Spotify Track card with its
  cover art, even when the page itself is a library or private playlist.
- Spotify Radio is a playback feature, not a public URL. Use a Spotify playlist or
  artist page instead. A generated seed playlist can be downloaded the same way.
- spotDL resolves metadata and matches audio on YouTube. Respect Spotify's and
  YouTube's terms and copyright law. This bridge is optional and intended for
  personal use.

## Telegram handoff (optional)

<p>
  <img src="docs/screenshots/telegram.png" alt="Paper-plane Telegram handoff button in the source card header" width="360">
</p>

Each source card has a paper-plane button. It copies the page link and opens
[@MegaSaverBot](https://t.me/MegaSaverBot). Press send if your Telegram client
prefills the chat; otherwise paste the copied link and send. The bot downloads
the video on its servers and sends the file in Telegram, so the extension does
not save it locally.

- MegaSaverBot supports YouTube, Instagram, TikTok, and Pinterest. Spotify is not
  supported.
- Telegram never sends the draft automatically. The page link is also copied to
  your clipboard, so paste and send if the draft is empty.
- The link goes to a third-party bot. Privacy and file-size limits are the bot’s.
- Fully automatic delivery would require your own Telegram bot/server. The
  extension cannot send messages as your account to a third-party bot.

## Self-hosted Telegram bot

You can run your own single-user bot instead of handing links to
@MegaSaverBot. It accepts a BotFather token and one `@username` (or numeric
id); every other message is ignored. Send a link and it shows a suggestion card
with the available qualities and formats plus your saved defaults; pick one and
it downloads with the same engine/native bridge, replies with a live progress
message, uploads the file as video/audio/document, and deletes its temp copy.
Files over Telegram's 50 MB cloud cap are compressed with ffmpeg to fit (audio
to MP3, video to a smaller H.264/AAC rendition); `/cancel` lists queued and
running downloads so you can stop a specific one.

```bash
TELEGRAM_BOT_TOKEN='123456789:AA…' TELEGRAM_ALLOWED_USER='@you' npm run bot

docker build -f Dockerfile.bot -t stream-save-bot .
docker run -d --name stream-save-bot --restart unless-stopped \
  -e TELEGRAM_BOT_TOKEN='123456789:AA…' \
  -e TELEGRAM_ALLOWED_USER='@you' \
  stream-save-bot
```

Commands: `/start`, `/help`, `/search <query>`, `/quality [720p]`,
`/format [mp3]`, `/cancel`, `/version`, `/id`. Send a title (not a URL) and the
bot searches YouTube/SoundCloud/site search pages for you. Long polling needs no
inbound ports. Files over 50 MB are compressed to fit (audio to MP3, video to a
smaller H.264/AAC rendition); a local Bot API server (`TELEGRAM_API_BASE`) lifts
the cap entirely. For servers without Docker, `npm run build:bot` produces a
`stream-save-bot` binary (also attached to releases) that only needs Python 3
and ffmpeg. See the [Telegram bot guide](docs/TELEGRAM-BOT.md).

## Install — Chrome / Edge / Brave / Chromium

1. Clone or download this repo.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode** (top right).
4. Click **Load unpacked**.
5. Select this project folder (the one that contains `manifest.json`).
6. Pin **Browser Video Downloader** / Stream Save from the toolbar puzzle icon.

## Install — Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…**.
3. Select `manifest.json` inside this project folder.
4. The extension stays loaded until Firefox restarts (temporary add-on). For a permanent install, sign it via [addons.mozilla.org](https://addons.mozilla.org/developers/) or use `web-ext run` during development.

```bash
npx web-ext run --source-dir .
```

## Usage

1. Open a page that plays an HLS video, or paste any video/music link into the **Add** bar at the top of the popup (or type a title to search).
2. Click the extension icon.
3. Press **Scan** (no reload) or **Reload** once, or just play the video while **Listening** is on.
4. Pick **Quality** and **Format**, then **Download** — the popup switches to the **Queue** tab with progress.
5. Choose where to save when the browser download dialog appears. Finished jobs also appear under **History**.

### Reload after code changes (Chrome)

```bash
./scripts/reinstall-chrome.sh
```

This opens Chromium with `--load-extension` pointing at this repo (dedicated profile under `.chrome-ext-profile/`). Then click **Reload** on the unpacked extension card.

## Development

```bash
# Run unit tests (parser, muxer, downloader with mocked fetch)
npm test
```

### Project layout

```
manifest.json          # MV3 — Chrome + Firefox
background.js          # Extension orchestration (tabs, storage, queue)
popup/                 # Extension UI
engine/                # Shared isomorphic engine API
cli/ + bin/            # Dependency-free CLI/TUI + Telegram bot entry
bot/                   # Self-hosted Telegram bot (polling, commands, uploads)
docs/                  # Usage, CLI, engine, Telegram bot guides + screenshots
lib/                   # Shared pure helpers (parser, detection, Spotify, sizes)
download/              # HLS segment fetch, AES-128, concat muxer
scripts/               # yt-dlp/spotDL native messaging host + installer
test/                  # Node test suite
```

### Permissions

| Permission | Why |
|------------|-----|
| `webRequest` | Detect media responses |
| `proxy` | Optional SOCKS5/HTTP proxy |
| `webRequestAuthProvider` | Proxy username/password |
| `tabs` / `scripting` | Refresh tab + DOM scan |
| `storage` | Settings + detected streams |
| `downloads` | Save the assembled file |
| `nativeMessaging` | Talk to the optional native bridge for YouTube (yt-dlp) and Spotify (spotDL) |
| `host_permissions: <all_urls>` | Fetch playlists and segments from CDNs |

## Documentation

- [Usage guide](docs/USAGE.md) — screenshots and step-by-step extension workflows
- [CLI guide](docs/CLI.md) — terminal usage, options, TUI flow
- [Engine architecture](docs/ENGINE.md) — shared API and web-server notes
- [Installation guide](INSTALL.md)
- [Troubleshooting](INSTALL.md#troubleshooting)

## Privacy

Everything runs locally in your browser. No analytics, no upload of playlists or video data to a server.

## License

MIT
