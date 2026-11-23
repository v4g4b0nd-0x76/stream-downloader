# Installation guide

## Chrome, Edge, Brave, Opera (Chromium)

1. Open the extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Choose the folder that contains `manifest.json` (this repo root).
5. Confirm **Browser Video Downloader** appears and is enabled.
6. Optional: pin it to the toolbar for one-click access.

### Verify it works

1. Open any site that uses HLS (many video players do).
2. Click the extension icon → **Scan** (or **Reload** once).
3. Play the video if needed; streams should appear within a few seconds.
4. Pick quality / format → **Download** (watch progress on the **Queue** tab).

### Quick reinstall / reload (Chrome)

```bash
./scripts/reinstall-chrome.sh
```

Opens Chrome with this folder loaded as an unpacked extension (profile: `.chrome-ext-profile/`). On the extensions page, click **Reload** after you change files.

## Firefox

### Temporary (quickest for trying it out)

1. Go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…**.
3. Select `manifest.json` from this repo.
4. Note: temporary add-ons are removed when Firefox restarts.

### Development with web-ext

```bash
npx web-ext run --source-dir .
```

### Permanent install

Sign and publish via [Firefox Add-on Developer Hub](https://addons.mozilla.org/developers/), or self-distribute a signed `.xpi`.

## YouTube playlists (yt-dlp)

YouTube downloads require the optional native host plus `yt-dlp` and `ffmpeg`:

```bash
./scripts/install-host.sh <YOUR_EXTENSION_ID>
```

Copy the extension ID from `chrome://extensions` (or use the popup's **Copy install
cmd** button). Then reload the extension. Open a playlist page and a **YouTube
Playlist** card appears — pick MP4 or MP3 and press **Download playlist**. Files are
saved to `~/Downloads` as `<title> [NN].<ext>` where `NN` is the playlist position.
The popup's gear menu shows the host status and has a **Check connection** button.

## Download options & SOCKS5 proxy

Open the popup → gear icon:

- **Concurrency / retries / format / filename** — how segments are fetched and saved
- **Smart detection / DOM scan** — catch HLS, MP4/WebM, and player-embedded URLs
- **SOCKS5 (or SOCKS4/HTTP) proxy** — optional; while enabled it routes browser traffic through your proxy (Chromium). Enter host/port, save, then **Test proxy IP**.

Disable the proxy when you are done so normal browsing is unaffected.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| No streams appear | Play the video, then **Scan** or **Reload** again. Some sites load playlists only after playback starts. |
| Toast says “undefined saved” / instant finish | Reload the extension (`./scripts/reinstall-chrome.sh`). Download now enqueues to the **Queue** tab; success only toasts a real filename after `chrome.downloads` starts. |
| Where is the download queue? | Popup tabs: **Streams \| Queue \| History**. Download auto-switches to **Queue**. |
| Download fails / CORS-like errors | Reload the extension after updating files. Ensure the extension still has host access. |
| Encrypted stream error | That playlist uses `EXT-X-KEY` (AES). Unsupported in this version. |
| `.ts` won’t play in the browser | Expected — open it in VLC, mpv, or similar. fMP4 streams save as `.mp4`. |
| Firefox missing after restart | Temporary add-ons don’t persist; reload via `about:debugging` or sign the add-on. |
| Proxy test fails | Confirm the SOCKS5 server is running and reachable; check host/port/auth. |
| Whole browser uses proxy | Expected on Chromium while proxy is enabled — turn it off in options. |

## Updating after code changes

- **Chromium:** open the extensions page → click the reload icon on the card.
- **Or run:** `bash scripts/reinstall-chrome.sh`
- **Firefox temporary:** remove and load `manifest.json` again, or restart `web-ext`.

## Where is the download queue?

Open the extension popup → tabs at the top:

| Tab | What it shows |
|-----|----------------|
| **Streams** | Detected HLS / video URLs |
| **Queue** | Active + queued downloads with live % |
| **History** | Last 50 finished / failed saves |

After you press **Download**, the popup switches to **Queue** automatically. A 40‑minute video will take a while — watch progress there; do not expect an instant “Saved” toast.
