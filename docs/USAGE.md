# Usage guide

Stream Save detects media sources in the current tab and downloads them from the
popup. HLS and progressive video download in the browser. YouTube, Spotify, and any
other yt-dlp-supported site use the optional native bridge (`yt-dlp` and `spotDL`).
For the terminal client, see the [CLI guide](CLI.md); for the shared engine API, see
[ENGINE.md](ENGINE.md).

- [Quick start](#quick-start)
- [Streams](#streams)
- [Queue and history](#queue-and-history)
- [HLS and progressive video](#hls-and-progressive-video)
- [YouTube](#youtube)
- [Spotify](#spotify)
- [Settings](#settings)
- [Troubleshooting](#troubleshooting)

## Quick start

1. Install the extension: see [INSTALL.md](../INSTALL.md).
2. Pin **Stream Save** from the browser toolbar.
3. Open a page with media, or use the **Add** bar at the top of the popup:
   - paste a video/music link (Vimeo, TikTok, SoundCloud, Bandcamp, Twitch, …)
   - or type a title to search across platforms, then press **Add** on a result
4. Click the extension icon.
5. Press **Scan page**. If nothing appears, play the media and press **Reload** once.
6. Pick a source, choose **Quality / Bitrate** and **Format**, then press **Download**.
7. The popup switches to **Queue**. Finished jobs appear in **History**.

Pasted links are resolved through the native bridge, so platform cards show the
real title, thumbnail, containers, and height/bitrate list. Adult platforms are
included in search only when enabled in Settings → Detection.

**Listening** is on by default. While it is on, the extension watches network requests
and adds new sources as they appear. You can pause it with the Listening toggle.

## Streams

<img src="screenshots/hls.png" alt="Streams tab showing an HLS master source card" width="380">

The **Streams** tab shows one card per detected source group. For HLS, duplicate media
playlists are merged into one card and the master playlist supplies the real quality
list.

- **Badges** describe the source: HLS Master, FMP4, TS, Live, Encrypted, YouTube
  Playlist, Spotify Playlist, Now playing, and so on.
- **Quality / Bitrate** lists real renditions when a master playlist exposes them.
- **Size** shows the exact file size when the server sends `Content-Length`, an HLS
  estimate from bandwidth × duration, or a Spotify estimate from bitrate × duration.
  Estimated values are marked.
- **Format** picks the output container. The options depend on the source.
- **Download** starts the job. **Copy command** copies the equivalent yt-dlp/spotDL
  command for terminal users.
- **Clear list** in the footer removes the current tab's detections.

If there are no cards, play the media for a few seconds, then press **Scan page** or
**Reload** once.

## Queue and history

<img src="screenshots/queue.png" alt="Queue tab with HLS and Spotify downloads in progress" width="380">

The **Queue** tab shows live and queued jobs:

- status chip and percentage
- elapsed/total media time where available
- speed and downloaded size
- segment or track progress
- phase trace: fetching, downloading, decrypting, converting, embedding metadata
- **Cancel** for active jobs
- **Clear completed** to remove finished jobs from the queue

<img src="screenshots/history.png" alt="History tab with completed downloads" width="380">

The **History** tab keeps the last 50 finished or failed jobs. Use **Clear history** to
remove them.

## HLS and progressive video

1. Open a page that plays an HLS or progressive video.
2. Press **Scan page** or **Reload** once.
3. Choose the HLS master or the progressive source.
4. Pick a quality and format.
5. Press **Download** and watch the **Queue**.

Output depends on the segment type:

| Source | Output | Notes |
|---|---|---|
| fMP4 / CMAF with `EXT-X-MAP` | `.mp4` | Init segment + media segments are concatenated |
| MPEG-TS segments | `.ts` | Plays in VLC, mpv, and similar players |
| Audio rendition | `.m4a` or `.mp3` where supported | In-browser audio extraction is limited; use the native bridge for more formats |

- **AES-128** HLS is decrypted in the browser.
- **SAMPLE-AES / DRM** is not supported.
- Live playlists are polled until `#EXT-X-ENDLIST` or the live cap in Settings.

## YouTube

<img src="screenshots/youtube.png" alt="YouTube Playlist source card" width="380">

YouTube downloads require the optional native host with **yt-dlp** and **ffmpeg**.
Setup is covered in [INSTALL.md](../INSTALL.md#youtube-playlists-yt-dlp) and in the
popup under **Settings → Native bridge**.

1. Open a YouTube video or playlist.
2. Press **Scan page**.
3. A **YouTube** video card or **YouTube Playlist** card appears.
4. Choose **MP4 (video)** or **MP3 (audio)** and a quality.
5. Press **Download** for a video, or **Download playlist** for a playlist.

Playlist items are saved to `~/Downloads` as `<title> [NN].<ext>`, for example
`My Song [03].mp3`. The Queue reports per-item progress.

Playlist and mix downloads use the dedicated **YouTube Playlist** card. Single-video
cards now always download only the selected video, even when the URL carries a
surrounding `list` or radio parameter.

### YouTube chapters

<img src="screenshots/youtube-chapters.png" alt="YouTube video card with timestamped chapters and per-chapter download actions" width="380">

If a video has official chapters or a timestamped description, the video card lists
them. Click a row's download icon to queue only that time range, or **Download all**
to queue every chapter as a separate file.

- Files are named `<chapter>.<ext>` — just the chapter title, with no video
  title or timestamp.
- The format and quality controls on the card apply to each chapter job.
- Accurate cuts use ffmpeg; the native host adds `--force-keyframes-at-cuts`.
- At least two timestamps are required. Detection uses official chapter markers and
  timestamp lines in the description.
- This applies to YouTube videos. Playlists use the playlist card; Spotify is separate.
- The CLI supports the same chapters with `--chapters` / `--chapter <n>`; see the
  [CLI guide](CLI.md#youtube-chapters).
- A region-blocked video (`Video unavailable`, `claimed content`, `blocked it`)
  cannot be read, so no chapter list is available. Use a proxy/VPN, the Telegram
  handoff, or another video.

## Spotify

Spotify does not provide downloadable audio through its public API. Stream Save uses
[spotDL](https://github.com/spotDL/spotify-downloader) as an optional local bridge:
spotDL reads Spotify metadata (title, artists, album, cover), matches the audio on
YouTube, downloads it, and embeds Spotify artwork and tags. No audio comes from Spotify.

### Setup

```bash
pipx install spotdl
pipx inject spotdl pysocks
./scripts/install-host.sh <YOUR_EXTENSION_ID>
```

Ensure `ffmpeg` is on your PATH. Then open the popup → **Settings → Native bridge** and
press **Check connection**. The status should include `yt-dlp`, `spotDL`, and `ffmpeg`.

### Download a track, album, playlist, or artist

<img src="screenshots/spotify.png" alt="Spotify Playlist source card with cover art" width="380">

1. Open a Spotify track, album, playlist, or artist page.
2. Press **Scan page**.
3. A Spotify card appears with the cover, title, type, and track count when available.
4. Choose a format and bitrate:
   - **MP3**, **M4A**, **Opus**, or **FLAC**
   - **128 kbps** is the standard choice
   - **256 kbps** is only offered when a YouTube Music Premium cookies file is set
   - **Match source** lets spotDL choose
5. The **Size** row estimates totals from the page duration and selected bitrate.
   Tracks without a known duration show “resolved by spotDL during download”.
6. Press **Download playlist / album / artist / track**.
7. The **Queue** reports the current track and `X/Y` completion, then the final file
   count.

Files are saved to `~/Downloads`; playlists use `<title> [N].<ext>`. Spotify tags and
cover art are embedded by spotDL.

### Download the currently playing song

<img src="screenshots/now-playing.png" alt="Spotify Now playing track card with cover art" width="380">

Play a song in the Spotify web player and press **Scan page**. The currently playing
track appears as a separate **Spotify Track** card with a **Now playing** badge and its
cover art. This works even when the page itself is a library, private playlist, or
rootlist page.

### Private playlists and 401 errors

Private or user-owned playlists can return:

```text
Failed to fetch playlist (401): https://spclient.wg.spotify.com/...
```

That means Spotify refused the request because it is tied to your account. Enable
**Use Spotify account for private playlists (spotDL user auth)** in
**Settings → Native bridge**, save, and retry. spotDL opens a Spotify login prompt;
complete it in the browser. Public playlists work without this.

If the 401 is displayed by the Spotify web page itself rather than the extension Queue,
log out and back in to Spotify.

### YouTube access and proxies

spotDL must reach YouTube or YouTube Music for matching. If YouTube is blocked on your
network, enable a proxy that can reach YouTube in **Settings → Network**, or use a
system VPN.

- HTTP(S) proxies work directly.
- SOCKS5 proxies need PySocks: `pipx inject spotdl pysocks`.
- The extension passes the proxy to spotDL, including username/password, and also
  passes it through `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`.

If the native host still reports `Cannot reach YouTube`, the proxy is not routing the
native process to YouTube. Test the proxy in the browser first, then retry.

### Cookies, bitrate, and account notes

- 256 kbps is hidden unless a cookies file is configured in
  **Settings → Native bridge**.
- The cookies file is a YouTube Music Premium cookies export, not a Spotify login.
- Spotify Radio is a playback feature, not a public URL. Use a playlist or artist page
  instead. A generated seed playlist can be downloaded the same way.
- spotDL matches audio on YouTube. Respect Spotify's and YouTube's terms and copyright
  law. This bridge is optional and intended for personal use.

## Send to Telegram

<img src="screenshots/telegram.png" alt="Paper-plane Telegram handoff button in the source card header" width="380">

The paper-plane button on a source card copies the page link and opens
[@MegaSaverBot](https://t.me/MegaSaverBot). Press send if the chat is prefilled;
otherwise paste the copied link and send. The bot downloads server-side and delivers
the file in Telegram, so nothing is saved on this machine.

- The button is hidden for Spotify sources. MegaSaverBot supports YouTube, Instagram,
  TikTok, and Pinterest.
- Telegram never sends the draft automatically. The page link is copied to your
  clipboard, so paste and send if the draft is empty.
- The link goes to a third-party bot. Privacy and file-size limits are the bot's.
- Fully automatic delivery would need your own Telegram bot/server. The extension
  cannot send messages as your Telegram account to another bot.

## Settings

<img src="screenshots/settings.png" alt="Native bridge settings with yt-dlp, spotDL, cookies, and private playlist auth" width="380">

Open the gear icon. Settings replace the main view; use the close button or the gear to
return.

### Download

- **Segment concurrency** controls parallel segment fetches and spotDL track threads.
- **Parallel jobs** controls how many queue jobs run at once.
- **Retries** is the per-segment retry count.
- **Default format**, **live cap**, and **filename template** control output.
- **Save as** asks where to save each file.

### Detection

- **Smart stream detection** enables URL/content-type heuristics.
- **Scan page DOM** looks for player-embedded sources.
- **Use yt-dlp when available** enables the native bridge for YouTube.
- Playlists and mixes are downloaded from the dedicated **YouTube Playlist** card;
  single-video cards stay single, even with a `list`/radio parameter in the URL.

### Native bridge

- Shows yt-dlp, spotDL, and ffmpeg status.
- **YT Music cookies file (optional)** enables 256 kbps.
- **Use Spotify account for private playlists** enables spotDL user auth.
- **Check connection** rechecks the native tools.
- **Copy setup command** copies the host installer, spotDL, and PySocks commands.

### Network

- Enable the proxy and set scheme, host, port, username, password, bypass list, and
  DNS-through-proxy.
- **Test proxy IP** verifies the browser proxy path.
- On Chromium the proxy applies to browser traffic while enabled. Disable it when you
  are done.

## Troubleshooting

| Symptom | Fix |
|---|---|
| No streams appear | Play the media for a few seconds, then **Scan page** or **Reload** once. |
| A card URL is `spclient.wg.spotify.com/...` | Old false positive from an earlier build. Reload the extension and press **Clear list**. Current builds ignore Spotify API hosts. |
| Spotify 401 / rootlist error | Private playlist. Enable **Use Spotify account for private playlists**, complete the login, or use a public playlist URL. |
| `SSLError` / `Cannot reach YouTube` | The native host cannot reach YouTube. Enable a proxy/VPN in **Settings → Network**. For SOCKS5, run `pipx inject spotdl pysocks`. |
| 256 kbps missing or fails | Set a valid YouTube Music Premium cookies file, or use 128 kbps. |
| spotDL not connected | `pipx install spotdl`, re-run `./scripts/install-host.sh <ID>`, then **Check connection**. |
| YouTube playlist downloads slowly | Playlists download track by track. Raise **Segment concurrency** for more spotDL threads, within YouTube's rate limits. |
| `spotDL` downloads the wrong song | Matching is metadata-based. Try the album or playlist version, or a different search. |

More fixes: [INSTALL.md → Troubleshooting](../INSTALL.md#troubleshooting).
