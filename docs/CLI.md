# CLI / TUI

`stream-save` is the terminal front-end for the shared engine. It accepts direct
HLS/progressive links, YouTube and Spotify URLs, and any site yt-dlp understands
(Vimeo, Dailymotion, Twitch, SoundCloud, Bandcamp, TikTok, Instagram, and many
more), lets you pick a real quality or format, and shows live progress. It can
also search across platforms with `--search`.

## Requirements

- Node.js 18 or newer.
- For YouTube and other platforms: `yt-dlp`, `ffmpeg`, and a JavaScript runtime
  (`deno`, `bun`, or `node`) on `PATH`. yt-dlp needs the runtime for YouTube
  signature/n challenges; the native bridge detects it and passes
  `--js-runtimes`.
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
stream-save https://vimeo.com/123456789 --list
```

Platform links are resolved through yt-dlp metadata, so `--list` shows the real
title, thumbnail, containers, and height/bitrate options. DRM services
(Deezer, Tidal, Apple Music, Amazon Music) are reported as not downloadable.

## Search across platforms

```bash
stream-save --search "lofi hip hop"
stream-save --search "live concert" --json
stream-save --search "documentary" --adult
```

`--search` queries YouTube, SoundCloud, and the search pages of other registered
platforms, prints numbered results, and (interactively) lets you pick one before
the normal quality/format flow. `--adult` includes adult platform search
providers; it is off by default.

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

Interactive runs open a full-screen, keyboard-driven app by default — with or
without a URL on the command line. The classic prompt CLI is still available
with `--cli` (see below); `--tui` selects the full-screen app explicitly.

```bash
stream-save
stream-save https://cdn.example/master.m3u8
stream-save --queue nightly.txt --start-at 22:30
stream-save --cli https://cdn.example/master.m3u8   # classic prompts
```

The screen has four areas: the **queue** (every link with its live status and
progress), **details** for the selected item (source info, format list, quality
list, chapter list), an event **log**, and a status bar with the key bindings.

```text
              ╭─ queue · 1 running ───────────────────────────────────────╮
              │ ▸ 01 show-a · MP4 (video)·best  ↓ 64% · 3.1 MB/s          │
              │   02 show-b · MPEG-TS  queued                             │
              ╰───────────────────────────────────────────────────────────╯
              ╭─ details · focus: format (Tab) ───────────────────────────╮
              │ HLS master · show a                                       │
              │ → /home/you/Downloads/01-show-a                           │
              │ format MP4 (video) · quality best                         │
              │ Tab focus lists · ↑↓/jk move · Enter apply · v video · m  │
              │ ▸ FORMAT ◂  (Enter applies)      QUALITY                  │
              │ ▸● MP4 (video)                   ● best available         │
              │   MP3 (audio)                      1080p                  │
              │ chapters: press c to load (YouTube videos)                │
              ╰───────────────────────────────────────────────────────────╯
              ◼ 1/2 · 2 jobs · yt-dlp ✓ · spotDL ✓   a add · d dl · …
```

The layout is centered and width-capped, so wide terminals stay tidy and long
URLs are always truncated inside their panels.

Key bindings:

| Key | Action |
| --- | --- |
| `/` | Command palette: `/audio`, `/video`, `/best`, `/720`, `/start`, `/add`, … |
| `Space` | Start the selected item (same as `d`) |
| `a` | Add a link (input box; queue file entries are preloaded) |
| `d` / `Enter` | Download the selected item now (arm it) |
| `D` | Arm and download every item |
| `v` | Switch the selected item to video (mp4) |
| `m` | Switch the selected item to audio (mp3) |
| `f` | Focus the format list directly |
| `s` | Schedule start/end for the item (`HH:MM`, `YYYY-MM-DD HH:MM`, `+15m`) |
| `o` | Edit the item's output directory |
| `c` | Load YouTube chapters; `Enter` on a chapter queues it as its own file |
| `T` | Pick tracks from a playlist/mix (filters, artist, ranges) |
| `t` | Send the item's YouTube link to @MegaSaverBot |
| `y` | Copy the item link to the clipboard |
| `x` | Remove the item (cancels it first when running) |
| `r` | Retry a failed item |
| `p` | Pause / resume the dispatcher (running downloads continue) |
| `gg` / `G` | Jump to the first / last item |
| `Ctrl+d` / `Ctrl+u` | Page down / up in the focused list |
| `Tab` | Move focus: queue → format → quality → chapters |
| `↑`/`↓` or `j`/`k` | Move within the focused list; `Enter` applies |
| `?` | Help overlay with all bindings |
| `q` / `Ctrl+C` | Quit, cancel running jobs, print the summary |

### Command palette

Press `/` anywhere in the TUI. With an empty query it lists the everyday
defaults; typing narrows commands and queue items together:

```text
╭─ commands (/) ───────────────────────────────────────────╮
│> 720█                                                     │
│                                                           │
│▸ quality 720p   set the selected item's quality to 720p   │
│  audio          switch selected item to audio (mp3)       │
│                                                           │
│  Enter run · ↑↓ select · Esc close                        │
╰───────────────────────────────────────────────────────────╯
```

- `/audio`, `/video`, `/best` — switch the selected item's format/quality
- `/720`, `/1080`, `/2160` — numeric quality shortcuts (`p` suffix optional)
- `/start`, `/all`, `/pause`, `/retry`, `/remove`, `/yank`, `/add`,
  `/schedule`, `/chapters`, `/telegram`, `/help`, `/quit`
- anything else filters the queue; `Enter` jumps to the matching item

The selected row is highlighted in the queue and in whichever detail list has
focus, and the footer always shows the keys for the focused panel.

Notes:

- New items are inspected immediately; format/quality defaults are preselected
  and can be changed per item before or during a queue run.
- `--start-at` / `--end-at` and per-entry times from a `--queue` file apply;
  waiting items show a countdown. `--yes` arms everything on start, `--jobs`
  sets the parallel limit.
- Chapter downloads inherit the parent item's format and quality and save as
  `<chapter>.<ext>` — the chapter title only.
- On quit you get the same per-item summary as the flag-driven queue;
  `--json` prints it as JSON.

If the terminal cannot run the alternate-screen app, the CLI falls back to the
classic prompt flow. `--cli`, `--no-tui`, `--json`, `--list`, `--telegram`, and
the chapter flags skip the TUI entirely.

## Classic prompt CLI (`--cli`)

The original prompt-driven CLI is still available alongside the TUI. Use
`--cli` to keep the classic flow; `--no-tui` runs the same commands without any
prompts (flags and defaults only), and the TUI falls back to these prompts if
the terminal cannot run it:

```text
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

Right after confirming the destination, the classic flow asks
`Run this download in the background? [y/N]`. Answering yes starts the same
download in a detached worker and returns the prompt immediately; when it
finishes, the worker prints one line to the same terminal
(`✔ background download finished · <path> · <size> · <time>`). Flagged runs use
`--background` or `--no-background` instead of the question. Background mode is
for direct HLS/progressive downloads and needs a real terminal.

## Send to Telegram

In the full-screen TUI, press `t` on a YouTube item. In the classic flow the
CLI asks where the result should go:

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
The repo now ships one: see the [Telegram bot guide](TELEGRAM-BOT.md) for
`npm run bot`, `Dockerfile.bot`, and the `stream-save-bot` binary.

## YouTube chapters

In the full-screen TUI, select a YouTube video item, press `c` to load its
chapters, then `Enter` on a chapter row to queue it as its own file (the child
inherits format/quality and output directory).

In the classic/flag flow, the CLI fetches metadata and offers chapter downloads
when timestamps are present:

```text
Chapters (2)
  1. Download the whole video
  2. Download 2 chapters separately  separate files
Select [1]: 2

→ Chapter 1/2 · Intro
[████████████████████] 100% · ...
✔ Saved Intro.mp4
```

Each chapter is downloaded as an independent yt-dlp section and saved as:

```text
<chapter>.<ext>
```

The filename is the chapter's own title — no video title and no timestamp — so
a timestamped music mix produces files like `Amerie - 1 Thing (2005).mp4`.

Use official YouTube chapters or timestamp lines in the description. At least two
timestamps are required. Accurate cuts use ffmpeg; the native host adds
`--force-keyframes-at-cuts`.

The CLI fetches metadata first, so a video that is region-blocked cannot expose
chapters or download sections. Use `--proxy`, a VPN, or the Telegram handoff in
that case.

If yt-dlp reads a video's metadata but finds **no downloadable formats**, the CLI
stops with a clear message instead of attempting a doomed job — that video is
blocked for your network (rights holder/region). See Troubleshooting.

## Playlists and mixes: pick tracks

Playlist pages and watch links carrying a `list=` (YouTube Music mixes/radio)
can download everything or only the tracks you pick. In the classic flow the
destination prompt is followed by a playlist question:

```text
Playlist / mix
  1. Just this video
  2. Download all tracks
  3. Select tracks…  artist, title, regex, ranges
Select [1]: 3
```

Scripted runs skip the prompt:

```bash
# See what is in the mix first
stream-save --list-tracks 'https://music.youtube.com/watch?v=…&list=RDAMVM…'

# Only Justice tracks except remixes, or track 2 and tracks 10-15
stream-save '<url>' --tracks 'artist:Justice; -title:remix' -y
stream-save '<url>' --tracks '2,10-15' -y

# Prompt for the selection, then download the chosen tracks
stream-save '<url>' --select-tracks
```

Selectors (join clauses with `;`, prefix `-` to remove, `only` to replace):

| Selector | Meaning |
| --- | --- |
| `1-5,8` | 1-based track numbers/ranges |
| `artist Justice` / `artist:Justice` | uploader/channel contains text |
| `title love` | title contains text |
| `re /daft\|justice/i` | regex on "title uploader" |
| `duration <5m`, `duration >=90s` | length comparison (`5m`, `90s`, `1h30m`) |
| `first 10`, `last 10` | first/last N entries |
| `all` | every entry |

The interactive prompt accepts the same selectors plus `drop <selector>`,
`only <selector>`, `list [selector]`, `none`, `invert`, and `done`. It previews
matches as you go and shows `selected/total`.

In the TUI, select a playlist/mix item and press `T`:

| Key | Action |
| --- | --- |
| `Space` | Toggle the highlighted track |
| `a` / `n` / `i` | Select all / none / invert |
| `u` | Add every track by the highlighted artist |
| `f` (or `/`) | Filter: plain text, `artist:`, `title:`, or `/regex/` |
| `A` / `N` | Add/remove every filtered track |
| `↑`/`↓`, `j`/`k`, `g`/`G`, `Ctrl+d/u` | Move |
| `Enter` | Download the selected tracks |
| `Esc` | Close without changes |

Selections persist on the queue item, so re-opening `T` restores them. Files
keep their original playlist index (`<title> [07].mp4`), which makes the picked
subset easy to match against the source list.

## Queues and scheduling

Pass several URLs, or a queue file, and the CLI downloads them in parallel —
each item into its own directory under the base output directory
(`~/Downloads` by default):

```bash
# Two links in parallel, each into its own folder
stream-save https://www.youtube.com/watch?v=AAA \
            https://www.youtube.com/watch?v=BBB \
            --jobs 2 --out-dir ~/Downloads --yes

# Queue file with per-item directories and start/end times
stream-save --queue nightly.txt --start-at 22:30 --end-at 06:00 --jobs 3 --yes
```

Queue file format — one entry per line, `#` comments, all columns after the URL
optional:

```text
https://www.youtube.com/watch?v=AAA | ~/Downloads/Music   | 22:30
https://www.youtube.com/playlist?list=PL1
https://cdn.example/movie.m3u8      | ~/Downloads/Films   | +15m | 23:00
```

Behavior:

- Each entry downloads into `outDir` when given, otherwise
  `<base>/<NN>-<slug>` (video/playlist id, or host+path).
- `--start-at` / per-entry start accepts `HH:MM`, `HH:MM:SS`,
  `YYYY-MM-DD HH:MM`, or `+90s`/`+15m`/`+2h`/`+1d` offsets. Bare `HH:MM` that is
  already past rolls to tomorrow. Items wait, visibly, until their time.
- `--end-at` closes the window: running downloads are cancelled, entries that
  never started are skipped, and a summary explains each one.
- `--jobs` caps parallel downloads (default 2, max 8). Every job runs in its
  own native host process, so YouTube/Spotify and direct links can run side by
  side.
- Quality/format flags (`--quality`, `--format`, `--bitrate`) apply to every
  entry. The schedule table, live per-item progress, and a final summary
  (saved/failed/skipped/cancelled) are always shown; `--json` prints the
  summary as JSON.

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

# Parallel queue from a file, starting at 22:30, hard stop at 06:00
stream-save --queue nightly.txt --start-at 22:30 --end-at 06:00 \
  --jobs 3 --out-dir ~/Downloads --yes

# Spotify playlist/album/artist/track
stream-save https://open.spotify.com/playlist/... \
  --format mp3 --bitrate 128k --out-dir ~/Downloads --yes

# Any yt-dlp platform, with real formats from metadata
stream-save https://vimeo.com/123456789 \
  --quality 1080p --format mp4 --out-dir ~/Downloads --yes
stream-save https://soundcloud.com/artist/track \
  --format mp3 --out-dir ~/Downloads --yes

# Search and download the first/best result
stream-save --search "lofi mix" --format mp3 --out-dir ~/Downloads --yes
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
| `--cookies-from-browser <name>` | Read cookies from chrome/firefox/edge/… |
| `--player-client <list>` | yt-dlp YouTube clients, e.g. `web_safari`, `tv,web` |
| `--user-auth` | spotDL Spotify login for private playlists |
| `--proxy <url>` | Proxy for YouTube/Spotify native downloads |
| `--playlist` / `--no-playlist` | Force a YouTube list or a single video |
| `--select-tracks` | Pick tracks interactively from a playlist/mix before downloading |
| `--tracks <selector>` | Scripted track selection (ranges, artist/title/regex/duration) |
| `--list-tracks` | Print the playlist/mix entries and exit |
| `--track-limit <n>` | Max entries to list/select (default 500, max 2000) |
| `--referer <url>` | Referer header for direct HLS/media requests (page URLs set it automatically) |
| `--background` | Download in a detached worker; the result prints in the same terminal when it finishes |
| `--no-background` | Always download in the foreground (skips the prompt) |
| `--concurrency <n>` | HLS segment concurrency |
| `--retries <n>` | HLS segment retries |
| `-y, --yes` | Skip the confirmation prompt |
| `--tui` | Open the full-screen TUI (default when interactive) |
| `--cli` | Use the classic prompt CLI instead of the full-screen TUI |
| `--no-tui` | Do not prompt; use flags/defaults |
| `--list` / `--json` | Inspect only |
| `--search <query>` | Search YouTube/SoundCloud/site search pages and pick a result |
| `--adult` | Include adult platform search providers |
| `--download` | Download after `--list`/`--json` |
| `--telegram` | Send a YouTube page link to @MegaSaverBot instead of downloading |
| `--chapters` | Download every detected YouTube chapter separately |
| `--chapter <n>` | Download only chapter number `n` (1-based) |
| `--queue <file>` | Queue file: `URL [| outDir [| start [| end]]]` |
| `--jobs <n>` | Parallel queue downloads (default 2, max 8) |
| `--start-at <time>` | When the queue (or an entry) may start |
| `--end-at <time>` | When the download window closes |

For YouTube/Spotify, the native tools choose filenames from the title. `--out`
contributes its containing directory; use `--out-dir` to be explicit.

## Spotify notes

- 256 kbps is only offered when `--cookies` is set.
- Private/user playlists need `--user-auth`; complete the Spotify login prompt.
- `spotDL` needs YouTube access. If YouTube is blocked, pass `--proxy` or use a
  system VPN. For SOCKS5, `pipx inject spotdl pysocks`.
- `--proxy` applies to YouTube/Spotify native jobs. Direct HLS/media requests use
  Node/system networking.
- At 480p and below yt-dlp prefers a single progressive MP4 file instead of
  DASH video+audio fragments. Some networks throttle the separate fragment
  streams hard; the progressive file downloads much faster and needs no merge.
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
- Platform/generic downloads, search, YouTube, and Spotify require their native
  tools; the CLI does not bundle yt-dlp, ffmpeg, or spotDL.
- The Telegram handoff is manual and YouTube-only; direct HLS/media and Spotify
  URLs are rejected. No local file is produced for a Telegram handoff.
- Chapter downloads are YouTube-video-only. The CLI must fetch yt-dlp metadata
  first, so a region-blocked video cannot expose chapters.

## Troubleshooting

- **HTTP 403 on a copied CDN link**: signed media URLs expire — the tail after
  `secure=…,` is a Unix timestamp. Pass the watch-page URL instead of the CDN
  link; the CLI re-resolves the freshest signed URL from the page, sends a
  browser `User-Agent`/`Referer`, and retries once if the token expires mid-job.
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
- **AdGuard / DNS filtering**: AdGuard (Home, app, or browser extension) can
  block YouTube’s media, API, or CDN hosts. That shows up as
  `SSL: UNEXPECTED_EOF_WHILE_READING`, timeouts, or a bogus “Video unavailable”.
  Allowlist `youtube.com`, `*.youtube.com`, `youtu.be`, `*.googlevideo.com`,
  `*.ytimg.com`, `*.ggpht.com`, `youtubei.googleapis.com`,
  `*.googleapis.com`, `*.spotify.com`, `*.scdn.co`, `*.spotifycdn.com` — or
  disable HTTPS filtering for `python3`/yt-dlp — and retry.
- A stale cookies file also causes SSL EOFs. Refresh or remove
  `~/.config/yt-dlp/youtube-cookies.txt`, or use a live session:
  `--cookies-from-browser firefox` (or `chrome`).
- **Plays in the browser but yt-dlp says blocked**: the browser is YouTube’s
  official client (signed-in session, BotGuard PO token, SABR). yt-dlp is a
  third-party API client; for label-claimed music YouTube answers it with the
  “claimed content … blocked it” error. Cookies alone usually don’t change that.
  Try `--cookies-from-browser <browser>`, `--player-client web_safari` (or
  `tv,web`), a PO-token provider (`bgutil-ytdlp-pot-provider`), `--proxy`/VPN,
  or `--telegram` so the bot’s network can attempt it.
- `Video unavailable`, `claimed content`, or `blocked it`: the rights holder has
  blocked the video for your region. This is not a chapter-detection bug; yt-dlp
  cannot read metadata or sections. Use `--proxy`/a VPN in another region,
  `--telegram` so the bot’s network can try, or choose another video.
- “no downloadable formats … metadata and chapters were read”: yt-dlp extracted
  the metadata (title/chapters work), but every media format is withheld from
  this network — the same rights/region block (availability can flap). The CLI
  warns and attempts anyway, then stops after the first blocked chapter instead
  of retrying every part.
- Spotify 401/rootlist: private playlist; enable `--user-auth` and complete the
  Spotify login prompt.
- 256 kbps: provide `--cookies` with a YouTube Music Premium cookies file.
