# Installation guide

For screenshots and step-by-step workflows, see the [usage guide](docs/USAGE.md).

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

YouTube downloads require the optional native host plus `yt-dlp`, `ffmpeg`, and a
supported JavaScript runtime for YouTube challenge solving (`deno`, `bun`, or `node`):

```bash
./scripts/install-host.sh <YOUR_EXTENSION_ID>
```

Copy the extension ID from `chrome://extensions` (or use the popup's **Copy setup
command** button). Then reload the extension. Open a playlist page and a **YouTube
Playlist** card appears — pick MP4 or MP3 and press **Download playlist**. Files are
saved to `~/Downloads` as `<title> [NN].<ext>` where `NN` is the playlist position.
The popup's gear menu shows the host status and has a **Check connection** button.
The host auto-detects `deno`, `bun`, or `node` and passes it to yt-dlp; the status shows
`js node`/`js deno`/`js bun`. If YouTube extraction fails, update yt-dlp and ensure the
chosen runtime is on `PATH`, then reconnect.

## Spotify tracks, albums, playlists & artists (spotDL)

Spotify does not expose downloadable audio through its API. Stream Save uses spotDL as
an optional local bridge: Spotify metadata (title, artists, album, cover) is matched to
YouTube audio, then saved with Spotify artwork and tags. No audio comes from Spotify.

1. Install spotDL, PySocks (for SOCKS5 proxies), and ensure `ffmpeg` is available:
   ```bash
   pipx install spotdl
   pipx inject spotdl pysocks
   ```
2. Re-run the native host installer:
   ```bash
   ./scripts/install-host.sh <YOUR_EXTENSION_ID>
   ```
3. Popup → gear → **Check connection**. The status should include `spotDL`.
4. Open a Spotify track, album, playlist, or artist page and scan it. Choose MP3, M4A,
   Opus, or FLAC plus a bitrate, then press Download. The Queue tab reports the current
   track and `X/Y` completion.
5. Optional: set a YouTube Music Premium cookies file in Settings → Native bridge.
   256 kbps is only offered when that file is configured; otherwise use 128 kbps or
   Match source.

spotDL must reach YouTube or YouTube Music for matching. If they are blocked on your
network, enable a proxy that can reach YouTube in Settings → Network or use a system
VPN. HTTP(S) proxies work directly; SOCKS5 needs PySocks (`pipx inject spotdl pysocks`).

Private/user playlists may return `401` / rootlist errors. Enable **Use Spotify account
for private playlists** in Settings → Native bridge and complete the spotDL login
prompt; public playlists work without it. The currently playing track is also detected
as a Spotify Track card, so single songs can be downloaded from a library page.

Spotify Radio is not a public URL. Use a playlist or artist page instead. spotDL
matches audio on YouTube; respect Spotify and YouTube terms and copyright law.

## Node CLI / TUI

The same engine is available from the terminal. It needs Node.js 18+; YouTube
needs yt-dlp/ffmpeg, and Spotify needs spotDL/ffmpeg on `PATH`.

```bash
# from the repository
npm run cli -- https://cdn.example/master.m3u8
npm run cli -- https://cdn.example/master.m3u8 --list
npm run cli -- <url> --quality 720p --format mp4 --out ./movie.mp4 --yes

# optional global command
npm link
stream-save <url>
```

The CLI spawns `scripts/ytdlp-host.py` directly for YouTube/Spotify, so it does
not need the extension's native-messaging manifest. See the
[CLI guide](docs/CLI.md) and [engine architecture](docs/ENGINE.md).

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
| Spotify card says “spotDL not connected” | Run `pipx install spotdl`, re-run `./scripts/install-host.sh <ID>`, then Settings → **Check connection**. |
| `SSLError` / `SSLEOFError` / “Cannot reach YouTube” | The native host cannot reach YouTube, so spotDL cannot match audio. Enable a proxy that can reach YouTube in Settings → Network, or use a VPN. For SOCKS5 run `pipx inject spotdl pysocks`; HTTP(S) proxies work directly. |
| `401` / `Failed to fetch playlist` / `rootlist` | The playlist is private or tied to your Spotify account. Enable **Use Spotify account for private playlists** in Settings → Native bridge and complete the login prompt, or use a public playlist URL. |
| `FileNotFoundError` / `youtube-cookies.txt` during audio conversion | The yt-dlp config (`~/.config/yt-dlp/config`) has a placeholder or missing `--cookies` path. Fix that line. **Check connection** now warns about missing cookie paths. |
| `KeyError('INNERTUBE_CONTEXT')`, “Only images are available”, or “Requested format is not available” | Update yt-dlp and ensure a supported JavaScript runtime (`deno`, `bun`, or `node`) is on `PATH`. The native host auto-detects it and passes `--js-runtimes`; **Check connection** shows `js node`/`js deno`. For the spotDL-managed yt-dlp run `pipx runpip spotdl install -U yt-dlp`; for a system binary run `sudo yt-dlp -U`. Re-run `./scripts/install-host.sh <ID>` after updating the host. |
| `Video unavailable`, `claimed content`, or `blocked it` | The rights holder blocked this video for your region. This is not a chapter/format bug; yt-dlp cannot read metadata, formats, or chapters. Use `--proxy`/a VPN in another region, the Telegram handoff (the bot’s network may work), or choose another video. |
| 256 kbps fails or is missing | 256 kbps needs a valid YouTube Music Premium cookies file in Settings → Native bridge. Use 128 kbps while testing. |
| spotDL downloads the wrong song | Matching is metadata-based; try a playlist or add the artist/album to the search. spotDL embeds Spotify cover/tags, not Spotify audio. |
| Spotify Radio has no card | Spotify Radio is playback-only. Use a playlist or artist page instead. |
| Whole browser uses proxy | Expected on Chromium while proxy is enabled — turn it off in options. |

## Updating after code changes

- **Chromium:** open the extensions page → click the reload icon on the card.
- **Or run:** `bash scripts/reinstall-chrome.sh`
- **Firefox temporary:** remove and load `manifest.json` again, or restart `web-ext`.

## Where is the download queue?

Open the extension popup → tabs at the top:

| Tab | What it shows |
|-----|----------------|
| **Streams** | Detected HLS / video / YouTube / Spotify sources |
| **Queue** | Active + queued downloads with live % |
| **History** | Last 50 finished / failed saves |

After you press **Download**, the popup switches to **Queue** automatically. A 40‑minute video will take a while — watch progress there; do not expect an instant “Saved” toast.
