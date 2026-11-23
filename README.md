# Stream Save — Browser Video Downloader

Chrome and Firefox extension that watches page network activity for HLS (`.m3u8`) playlists, lets you pick quality / format, and downloads the video **entirely in the browser** — no ffmpeg for HLS. YouTube and Spotify use an optional native helper (yt-dlp and spotDL). The same shared engine also powers a dependency-free Node CLI/TUI.

[Usage guide](docs/USAGE.md) · [CLI guide](docs/CLI.md) · [Engine](docs/ENGINE.md) · [Installation](INSTALL.md) · [Troubleshooting](INSTALL.md#troubleshooting)

## Features

- **Scan / Reload** — scan the page without reload, or reload once to catch fresh traffic
- **Smart detection** — HLS (`.m3u8` + heuristics), progressive MP4/WebM, DASH (detect-only), DOM/player sources
- **Quality picker** — choose a variant from master playlists (e.g. 1080p · 5.2 Mbps)
- **Size preview** — exact Content-Length for direct files, HLS bandwidth × duration estimates, and Spotify bitrate × duration estimates
- **Full-video HLS** — downloads every VOD segment; live playlists are polled until `#EXT-X-ENDLIST` or a time cap
- **Download queue + history** — popup tabs **Streams | Queue | History** (serial queue, last 50 jobs persisted)
- **Download options** — concurrency, retries, format, filename template, live cap, save-as dialog
- **YouTube video** — downloads video or audio through the optional yt-dlp native host
- **YouTube playlists** — detects playlist pages (and watch pages carrying a `list` param) and downloads every item as MP4 video or MP3 audio, saved as `<title> [NN].<ext>`
- **Spotify tracks / albums / playlists / artist pages** — detects Spotify pages and downloads through the optional spotDL bridge, with Spotify cover art and tags, MP3/M4A/Opus/FLAC and per-track progress
- **Telegram handoff** — copy a page link and open @MegaSaverBot; the bot downloads server-side and sends the file in Telegram, with no local save
- **SOCKS5 / SOCKS4 / HTTP proxy** — optional browser proxy with IP test (gear → options)
- **Parallel segment fetch** — concurrent downloads with retries and cancel support
- **Shared engine + CLI/TUI** — the same engine runs in the extension and in a dependency-free terminal client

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
npm run cli -- https://cdn.example/master.m3u8
npm run cli -- https://cdn.example/master.m3u8 --list
npm run cli -- <url> --quality 720p --format mp4 --out ./movie.mp4 --yes
npm run cli -- https://www.youtube.com/watch?v=... --telegram
```

It accepts direct HLS/progressive links, YouTube videos/playlists, and Spotify
tracks/albums/playlists/artists, with quality/bitrate choices and a live progress
bar. YouTube/Spotify use the same Python native bridge as the extension.

For YouTube, `--telegram` hands the page link to @MegaSaverBot instead of
downloading locally; the bot delivers the file in Telegram. The interactive TUI
offers the same choice before it asks for quality/format.

- [CLI guide](docs/CLI.md) — commands, TUI flow, options, examples
- [Engine architecture](docs/ENGINE.md) — shared API, platform adapters, web-server notes

## How downloads work (no ffmpeg)

| HLS segment type | Output | Method |
|------------------|--------|--------|
| **fMP4 / CMAF** (`.m4s` + `EXT-X-MAP`) | `.mp4` | Concatenate init + media segments (valid fragmented MP4) |
| **MPEG-TS** (`.ts`) | `.ts` | Concatenate segments (plays in VLC, mpv, etc.) |

This is the most portable approach: zero native dependencies, works on every OS, and avoids shipping a heavy transmuxer. **AES-128** HLS is decrypted in-browser with Web Crypto (same model as ffmpeg). `SAMPLE-AES` / DRM are not supported. Live playlists without `#EXT-X-ENDLIST` download the currently available snapshot only.

## YouTube videos & playlists (yt-dlp)

HLS and progressive downloads stay fully in-browser. YouTube needs the optional
**yt-dlp native host** (yt-dlp and ffmpeg must be installed):

1. Open the popup → gear → **Copy install cmd**, or run:
   ```bash
   ./scripts/install-host.sh <YOUR_EXTENSION_ID>
   ```
2. Click **Check connection** — it should show the yt-dlp version.
3. Open a YouTube playlist (or a watch page with `&list=…`). A **YouTube Playlist**
   card appears with format **MP4 (video)** / **MP3 (audio)** and quality options.
4. Press **Download playlist**. Items are saved to `~/Downloads` as
   `<title> [NN].<ext>` (for example `My Song [03].mp3`), with per-item progress
   on the Queue tab.

The global *Allow downloading full YouTube playlists / mixes* option still applies
to single-video cards that carry a playlist parameter.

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

1. Open a page that plays an HLS video.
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
cli/ + bin/            # Dependency-free CLI/TUI
docs/                  # Usage, CLI, engine guides + screenshots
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
