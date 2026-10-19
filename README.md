# Stream Save — Browser Video Downloader

Chrome and Firefox extension that watches page network activity for HLS (`.m3u8`) playlists, lets you pick quality / format, and downloads the video **entirely in the browser** — no ffmpeg, no native helpers.

## Features

- **Refresh & Scan** — reload the tab and listen for `.m3u8` traffic
- **Quality picker** — choose a variant from master playlists (e.g. 1080p · 5.2 Mbps)
- **Format option** — Auto / MP4 / MPEG-TS (see how downloads work below)
- **Parallel segment fetch** — concurrent downloads with retries and cancel support
- **Modern popup UI** — progress, speed, empty/error/success states

## How downloads work (no ffmpeg)

| HLS segment type | Output | Method |
|------------------|--------|--------|
| **fMP4 / CMAF** (`.m4s` + `EXT-X-MAP`) | `.mp4` | Concatenate init + media segments (valid fragmented MP4) |
| **MPEG-TS** (`.ts`) | `.ts` | Concatenate segments (plays in VLC, mpv, etc.) |

This is the most portable approach: zero native dependencies, works on every OS, and avoids shipping a heavy transmuxer. Encrypted (`EXT-X-KEY`) streams are detected and blocked with a clear error. Live playlists without `#EXT-X-ENDLIST` download the currently available snapshot only.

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
3. Press **Refresh & Scan** (or just play the video while **Listening** is on).
4. Pick **Quality** and **Format**, then **Download**.
5. Choose where to save when the browser download dialog appears.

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
test/                  # Node test suite
```

### Permissions

| Permission | Why |
|------------|-----|
| `webRequest` | Detect `.m3u8` responses |
| `tabs` | Refresh active tab / scope streams |
| `storage` | Remember detected streams per session |
| `downloads` | Save the assembled file |
| `host_permissions: <all_urls>` | Fetch playlists and segments from CDNs |

## Privacy

Everything runs locally in your browser. No analytics, no upload of playlists or video data to a server.

## License

MIT
