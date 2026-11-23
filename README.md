# Stream Save — Browser Video Downloader

Chrome and Firefox extension that watches page network activity for HLS (`.m3u8`) playlists, lets you pick quality / format, and downloads the video **entirely in the browser** — no ffmpeg for HLS. YouTube videos and playlists use an optional yt-dlp native helper.

## Features

- **Scan / Reload** — scan the page without reload, or reload once to catch fresh traffic
- **Smart detection** — HLS (`.m3u8` + heuristics), progressive MP4/WebM, DASH (detect-only), DOM/player sources
- **Quality picker** — choose a variant from master playlists (e.g. 1080p · 5.2 Mbps)
- **Full-video HLS** — downloads every VOD segment; live playlists are polled until `#EXT-X-ENDLIST` or a time cap
- **Download queue + history** — popup tabs **Streams | Queue | History** (serial queue, last 50 jobs persisted)
- **Download options** — concurrency, retries, format, filename template, live cap, save-as dialog
- **YouTube video** — downloads video or audio through the optional yt-dlp native host
- **YouTube playlists** — detects playlist pages (and watch pages carrying a `list` param) and downloads every item as MP4 video or MP3 audio, saved as `<title> [NN].<ext>`
- **SOCKS5 / SOCKS4 / HTTP proxy** — optional browser proxy with IP test (gear → options)
- **Parallel segment fetch** — concurrent downloads with retries and cancel support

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
background.js          # m3u8 detection + download orchestration
popup/                 # UI
lib/m3u8-parser.js     # Master / media playlist parser
download/              # Parallel fetch + safe concat muxer
scripts/               # yt-dlp native messaging host + installer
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
| `nativeMessaging` | Talk to the optional yt-dlp host for YouTube videos/playlists |
| `host_permissions: <all_urls>` | Fetch playlists and segments from CDNs |

## Privacy

Everything runs locally in your browser. No analytics, no upload of playlists or video data to a server.

## License

MIT
