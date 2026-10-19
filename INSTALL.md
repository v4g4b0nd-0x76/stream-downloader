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
2. Click the extension icon → **Refresh & Scan**.
3. Play the video if needed; streams should appear within a few seconds.
4. Pick quality / format → **Download**.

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

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| No streams appear | Play the video, then **Refresh & Scan** again. Some sites load playlists only after playback starts. |
| Download fails / CORS-like errors | Reload the extension after updating files. Ensure the extension still has host access. |
| Encrypted stream error | That playlist uses `EXT-X-KEY` (AES). Unsupported in this version. |
| `.ts` won’t play in the browser | Expected — open it in VLC, mpv, or similar. fMP4 streams save as `.mp4`. |
| Firefox missing after restart | Temporary add-ons don’t persist; reload via `about:debugging` or sign the add-on. |

## Updating after code changes

- **Chromium:** open the extensions page → click the reload icon on the card.
- **Firefox temporary:** remove and load `manifest.json` again, or restart `web-ext`.
