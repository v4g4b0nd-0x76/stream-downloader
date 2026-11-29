# Telegram bot

A self-hosted, single-user Telegram bot that downloads a link and sends the
file back in chat — like @MegaSaverBot, but running on your own machine. It
uses the same engine and native bridge as the CLI: HLS, direct MP4/WebM,
YouTube, and Spotify all work when the native tools are installed.

Only the configured `@username` (or numeric user id) gets a response. Messages
from anyone else are ignored and logged.

## Create the bot

1. Open [@BotFather](https://t.me/BotFather), send `/newbot`, pick a name and a
   username, and copy the token (`123456789:AA…`).
2. Get your own username (`@you`) or numeric id. You can start the bot, send
   `/id`, and read the id from the log if you only configure a username later.

## Run it

```bash
TELEGRAM_BOT_TOKEN='123456789:AA…' \
TELEGRAM_ALLOWED_USER='@you' \
npm run bot
```

On success it logs the bot handle and the allowed user, then long-polls. Stop
with `Ctrl-C`; SIGTERM also shuts it down cleanly.

Flags mirror the env vars:

```bash
npm run bot -- --token '123:AA…' --user @you --quality 720p --format mp4
```

## Commands

| Command | Purpose |
| --- | --- |
| `/start` | Welcome text and current defaults |
| `/help` | Command list and current quality/format |
| `/quality` | Show the current quality |
| `/quality 720p` | Set quality (`best`, `auto`, or a height such as `480p`, `720p`, `1080p`) |
| `/format` | Show the current format |
| `/format mp3` | Set format (`mp4`, `mp3`, `m4a`, `ts`, `webm`, `mkv`, `flac`, `auto`) |
| `/cancel` | Pick a queued or running download to cancel |
| `/version` | Bot, Node, yt-dlp, ffmpeg, and spotDL versions |
| `/id` | Show your Telegram user id |

Then send a link. The bot inspects it first and replies with a **suggestion
card**: the recommended quality/format, inline buttons for every available
quality and format, and `⭐ Download best` for your saved defaults. Your current
defaults are marked with `•`. Tapping a quality or format starts the download;
the card shows what was chosen and a progress message follows.

On startup it also registers these commands as Telegram's `/` menu.

Per-chat work is serialized: a second download from the same user waits for the
first to finish, while different users (if you ever allow more) run in
parallel. One download at a time keeps small servers comfortable. `/cancel`
lists every queued/running download as a button; cancelling a running job
aborts its fetch, and cancelling a queued one removes it before it starts.

## Configuration

| Env var | Flag | Default | Purpose |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | `--token` | — | BotFather token (required) |
| `TELEGRAM_ALLOWED_USER` | `--user` | — | `@username` or numeric id (required) |
| `TELEGRAM_QUALITY` | `--quality` | `best` | Default quality |
| `TELEGRAM_FORMAT` | `--format` | `mp4` | Default format |
| `TELEGRAM_MAX_UPLOAD_MB` | `--max-upload-mb` | `50` | Telegram's cloud bot upload limit |
| `STREAM_SAVE_DATA` | `--data-dir` | OS temp dir | Download scratch space |
| `TELEGRAM_POLL_TIMEOUT` | `--poll-timeout` | `25` | Long-poll seconds (1–60) |

## Docker (recommended for a VPS)

```bash
docker build -f Dockerfile.bot -t stream-save-bot .

docker run -d --name stream-save-bot \
  --restart unless-stopped \
  --memory 512m --cpus 1 \
  -e TELEGRAM_BOT_TOKEN='123456789:AA…' \
  -e TELEGRAM_ALLOWED_USER='@you' \
  -v stream-save-bot-data:/data \
  stream-save-bot
```

- Long polling needs **no inbound ports** and works behind NAT.
- One process per token. A second instance (or a configured webhook) causes a
  `409 Conflict`; stop the other consumer or call `deleteWebhook`.
- `/data` is scratch space for downloads; a named volume or `--tmpfs /data`
  both work, files are deleted after upload.
- The image runs as the unprivileged `node` user and stops on SIGTERM.
- Telegram's cloud Bot API caps bot uploads at 50 MB. Lower quality (`/quality
  480p`) or use `/format mp3` for longer videos. A local Bot API server is the
  only way around the cap.

## Binary (no Docker)

Build locally or download the release archive:

```bash
npm run build:bot          # dist-bot/stream-save-bot
npm run build:bot -- --outdir dist-bot
```

Ship the binary with `yt-dlp` next to it (the release archive includes the
Linux `yt-dlp` build). The server still needs:

- **Python 3.9+** for the native bridge (`yt-dlp`/`spotDL` downloads)
- **ffmpeg** on `PATH`
- Optional: **spotDL** for Spotify links (`pipx install spotdl`)

Direct HLS/progressive links work without Python, yt-dlp, or spotDL.

```bash
TELEGRAM_BOT_TOKEN='123:AA…' TELEGRAM_ALLOWED_USER='@you' ./stream-save-bot
```

Keep it alive with systemd:

```ini
[Unit]
Description=Stream Save Telegram bot
After=network-online.target

[Service]
Environment=TELEGRAM_BOT_TOKEN=123:AA…
Environment=TELEGRAM_ALLOWED_USER=@you
ExecStart=/opt/stream-save/stream-save-bot
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

## Troubleshooting

- `401 Unauthorized`: the token is wrong or revoked; copy it again from
  BotFather.
- `409 Conflict`: another bot process or webhook is polling the same token.
- `400 Bad Request: … file is too big`: over the 50 MB cloud limit; lower
  `/quality` or switch to audio.
- YouTube extraction errors: update yt-dlp and keep a JS runtime (`node`)
  available; the native host passes `--js-runtimes node`.
- Spotify errors: install spotDL (`pipx install spotdl`); 256 kbps needs a
  YouTube Music Premium cookies file, which the bot does not currently expose.
