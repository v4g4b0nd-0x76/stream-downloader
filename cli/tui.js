/**
 * Lightweight terminal UI for the Stream Save CLI.
 * No dependencies; uses readline + ANSI and falls back to plain logs.
 */

import { createInterface } from 'node:readline/promises';
import {
  formatBytes,
  formatBitrate,
  formatDuration,
  formatSpeed,
  truncate,
} from '../engine/format.js';

const COLOR =
  !process.env.NO_COLOR &&
  process.stdout.isTTY &&
  process.env.TERM !== 'dumb';

const codes = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  amber: '\x1b[38;5;214m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  gray: '\x1b[90m',
};

/**
 * @param {keyof codes} code
 * @param {string} text
 */
export function paint(code, text) {
  if (!COLOR) return String(text);
  return `${codes[code] || ''}${text}${codes.reset}`;
}

export const FORMAT_LABELS = {
  mp4: 'MP4 (video)',
  m4a: 'M4A (audio)',
  ts: 'MPEG-TS',
  mp3: 'MP3 (audio)',
  webm: 'WebM',
  opus: 'Opus',
  flac: 'FLAC',
  aac: 'AAC',
  bin: 'Binary',
};

/**
 * @param {string} format
 */
export function formatLabel(format) {
  return FORMAT_LABELS[format] || String(format || '').toUpperCase();
}

/**
 * @param {string} text
 */
export function kindLabel(source) {
  if (source.kind === 'hls') {
    return source.type === 'master' ? 'HLS master' : 'HLS media';
  }
  if (source.kind === 'youtube-playlist') return 'YouTube playlist';
  if (source.kind === 'youtube') return 'YouTube video';
  if (source.kind === 'spotify') {
    return `Spotify ${source.spotifyType || 'music'}`;
  }
  if (source.kind === 'platform') {
    return `${source.platformLabel || 'Web'} link`;
  }
  if (source.kind === 'generic') return 'Web video';
  return 'Direct media';
}

/**
 * @param {object} source
 */
export function sourceHeading(source) {
  const kind = kindLabel(source);
  const title = String(source.title || '').trim();
  return title && title.toLowerCase() !== kind.toLowerCase()
    ? `${kind} · ${title}`
    : kind;
}

/**
 * @param {object} source
 */
export function printHeader(source) {
  const lines = [];
  lines.push('');
  lines.push(`  ${paint('amber', 'STREAM SAVE')}  ${paint('dim', 'engine')}`);
  lines.push('');
  lines.push(`  ${paint('bold', sourceHeading(source))}`);
  lines.push(`  ${paint('gray', truncate(source.url, 92))}`);

  const facts = [];
  if (source.duration) facts.push(`duration ${formatDuration(source.duration)}`);
  if (source.segmentCount) facts.push(`${source.segmentCount} segments`);
  if (source.sizeBytes) facts.push(`size ${formatBytes(source.sizeBytes)}`);
  if (source.isLive) facts.push('live');
  if (source.encrypted) facts.push(`encrypted ${source.encryptionMethod || ''}`.trim());
  if (facts.length) lines.push(`  ${paint('dim', facts.join(' · '))}`);

  process.stderr.write(`${lines.join('\n')}\n`);
}

/**
 * @param {object} source
 * @param {boolean} [json]
 */
export function printSourceJson(source, json = false) {
  if (json) {
    process.stdout.write(`${JSON.stringify(source, null, 2)}\n`);
    return;
  }

  const rows = [];
  rows.push(paint('bold', sourceHeading(source)));
  rows.push(paint('gray', source.url));
  rows.push('');

  if (source.kind === 'spotify') {
    rows.push(`formats   ${source.formats.join(', ')}`);
    rows.push(
      `bitrates  ${source.bitrates
        .map((b) => `${b.id}${b.requiresCookies ? ' (needs cookies)' : ''}`)
        .join(', ')}`,
    );
  } else {
    rows.push(`${paint('dim', '#   quality                  bitrate      size')}`);
    (source.qualities || []).forEach((q, index) => {
      const number = String(index + 1).padStart(2, ' ');
      const label = truncate(q.label || q.id, 24).padEnd(24, ' ');
      const bitrate = formatBitrate(q.bandwidth).padEnd(11, ' ');
      const size = q.sizeBytes ? formatBytes(q.sizeBytes) : '—';
      rows.push(`${number}  ${label} ${bitrate} ${size}`);
    });
    rows.push('');
    rows.push(`formats   ${(source.formats || []).join(', ')}`);
  }

  if (source.warnings?.length) {
    rows.push('');
    source.warnings.forEach((warning) => rows.push(paint('dim', `! ${warning}`)));
  }

  process.stdout.write(`${rows.join('\n')}\n`);
}

/**
 * @param {object} [options]
 */
export function createPrompter(options = {}) {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  });

  return {
    rl,

    /**
     * @param {string} label
     * @param {string} [defaultValue]
     */
    async ask(label, defaultValue = '') {
      const suffix = defaultValue ? paint('dim', ` [${defaultValue}]`) : '';
      const answer = (await rl.question(`${label}${suffix}: `)).trim();
      return answer || defaultValue;
    },

    /**
     * @param {object} prompt
     * @param {string} prompt.title
     * @param {object[]} prompt.options
     * @param {number} [prompt.defaultIndex]
     * @param {(option: object, index: number) => string} [prompt.render]
     * @returns {Promise<object>}
     */
    async select({ title, options, defaultIndex = 0, render }) {
      if (!options.length) throw new Error(`No options for ${title}`);
      const draw = (option, index) =>
        render ? render(option, index) : defaultOptionLine(option, index);

      process.stdout.write(`\n${paint('bold', title)}\n`);
      options.forEach((option, index) => {
        process.stdout.write(`  ${draw(option, index)}\n`);
      });

      for (;;) {
        const answer = (
          await rl.question(
            `Select${paint('dim', ` [${defaultIndex + 1}]`)}: `,
          )
        ).trim();
        if (!answer) return options[defaultIndex] || options[0];

        const index = Number(answer);
        if (Number.isInteger(index) && index >= 1 && index <= options.length) {
          return options[index - 1];
        }

        const needle = answer.toLowerCase();
        const found = options.find(
          (option, i) =>
            String(option.id).toLowerCase() === needle ||
            String(option.label || '').toLowerCase() === needle ||
            String(draw(option, i)).toLowerCase().includes(needle),
        );
        if (found) return found;

        process.stdout.write(
          `${paint('red', `Enter 1-${options.length} or a name.`)}\n`,
        );
      }
    },

    /**
     * @param {string} question
     * @param {boolean} [defaultValue]
     */
    async confirm(question, defaultValue = true) {
      const hint = defaultValue ? '[Y/n]' : '[y/N]';
      const answer = (await rl.question(`${question} ${paint('dim', hint)} `))
        .trim()
        .toLowerCase();
      if (!answer) return defaultValue;
      return answer === 'y' || answer === 'yes';
    },

    close() {
      rl.close();
    },
  };
}

/**
 * @param {object} option
 * @param {number} index
 */
export function defaultOptionLine(option, index) {
  const bits = [option.label || option.id];
  if (option.bandwidth) bits.push(paint('dim', formatBitrate(option.bandwidth)));
  if (option.resolution) bits.push(paint('dim', option.resolution));
  if (option.detail) bits.push(paint('dim', option.detail));
  if (option.sizeBytes) bits.push(paint('dim', formatBytes(option.sizeBytes)));
  if (option.requiresCookies) bits.push(paint('dim', 'needs cookies'));
  return `${paint('amber', `${index + 1}.`)} ${bits.join('  ')}`;
}

/**
 * Live progress bar with a plain non-TTY fallback.
 */
export class ProgressBar {
  /**
   * @param {object} [options]
   * @param {boolean} [options.interactive]
   * @param {number} [options.width]
   */
  constructor(options = {}) {
    this.interactive =
      options.interactive ?? Boolean(process.stderr.isTTY);
    this.width = options.width ?? 20;
    this.lastRender = 0;
    this.lastPercent = -1;
    this.lastPhase = '';
    this.lastPlain = 0;
  }

  /**
   * Show an immediate status after the user confirms, before the first
   * progress event arrives.
   * @param {string} message
   */
  start(message = 'Starting download…') {
    this.lastPercent = -1;
    this.lastPhase = 'start';
    this.lastPlain = 0;
    this.lastRender = 0;
    process.stderr.write(`\n${paint('amber', '→')} ${message}\n`);
  }

  /**
   * @param {object} p
   */
  update(p = {}) {
    let percent = Number(p.percent);
    if (!Number.isFinite(percent)) {
      if (p.total) percent = (Number(p.loaded || 0) / p.total) * 100;
      else if (p.itemCount) percent = (Number(p.itemIndex || 0) / p.itemCount) * 100;
      else percent = this.lastPercent >= 0 ? this.lastPercent : 0;
    }
    percent = Math.max(0, Math.min(100, percent));
    const previousPercent = this.lastPercent;

    const total = Number(p.total) || 0;
    const loaded = Number(p.loaded) || 0;
    const speed = p.speedBps || p.speed || 0;
    const eta = Number(p.etaSeconds) || 0;
    const fragIndex = Number(p.fragIndex) || 0;
    const fragCount = Number(p.fragCount) || 0;
    const message =
      p.message || (p.phase && p.phase !== 'downloading' ? p.phase : '');

    const bits = [`${percent.toFixed(0)}%`];
    if (total) bits.push(`${formatBytes(loaded)}/${formatBytes(total)}`);
    else if (loaded) bits.push(formatBytes(loaded));
    if (speed) bits.push(formatSpeed(speed));
    if (eta) bits.push(`ETA ${formatDuration(eta)}`);
    if (fragCount) bits.push(`frag ${fragIndex}/${fragCount}`);
    if (message) bits.push(truncate(message, 48));

    const columns = process.stderr.columns || 100;
    const line = truncate(
      `${this.bar(percent)} ${bits.join(' · ')}`,
      Math.max(30, columns - 1),
    );
    const now = Date.now();

    if (this.interactive) {
      if (now - this.lastRender < 80 && percent < 100) return;
      this.lastPercent = percent;
      this.lastRender = now;
      process.stderr.write(`\r\x1b[2K${line}`);
      return;
    }

    const phase = p.phase || '';
    if (
      percent >= previousPercent + 10 ||
      phase !== this.lastPhase ||
      now - this.lastPlain > 5000
    ) {
      this.lastPercent = percent;
      this.lastPhase = phase;
      this.lastPlain = now;
      process.stderr.write(`${line}\n`);
    }
  }

  /**
   * @param {number} percent
   */
  bar(percent) {
    const filled = Math.max(
      0,
      Math.min(this.width, Math.round((percent / 100) * this.width)),
    );
    return `[${'█'.repeat(filled)}${'░'.repeat(this.width - filled)}]`;
  }

  /**
   * @param {string} message
   */
  finish(message) {
    if (this.interactive) process.stderr.write('\r\x1b[2K');
    process.stderr.write(`${paint('green', '✔')} ${message}\n`);
  }

  /**
   * @param {string} message
   */
  fail(message) {
    if (this.interactive) process.stderr.write('\r\x1b[2K');
    process.stderr.write(`${paint('red', '✖')} ${message}\n`);
  }
}

/**
 * @param {string[]} warnings
 */
export function printWarnings(warnings = []) {
  warnings.forEach((warning) => {
    process.stderr.write(`${paint('dim', `! ${warning}`)}\n`);
  });
}

/**
 * @param {object} result
 * @param {boolean} [json]
 */
export function printResult(result, json = false) {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (result.path) {
    const bytes = Number(result.bytes) || 0;
    process.stdout.write(
      `${result.path}${bytes ? `\t${bytes} bytes` : ''}\n`,
    );
    return;
  }
  if (result.filename) {
    process.stdout.write(`${result.filename}\n`);
  }
}

/**
 * @param {object} source
 * @param {number} index
 */
export function qualityRender(source, index) {
  const option = source.qualities[index];
  return defaultOptionLine(option, index);
}

/**
 * @param {object} source
 */
export function formatChoices(source) {
  return (source.formats || []).map((format) => ({
    id: format,
    label: format.toUpperCase(),
  }));
}

export function printHelp() {
  const text = `
${paint('amber', 'Stream Save')} ${paint('dim', 'CLI / TUI')}

Interactive runs open the full-screen TUI (press ? for keys, / for commands);
--cli uses the classic prompt CLI, --no-tui runs without prompts. Multiple
URLs or --queue download in parallel with per-item directories and scheduling.

Usage:
  stream-save [urls...] [options]
  npm run cli -- [urls...] [options]

Interface:
  --tui                  Full-screen TUI (default when interactive)
  --cli                  Classic prompt CLI (no full-screen app)
  --no-tui               Never prompt; use flags/defaults only

Inspecting:
  --list                 Print source/quality table and exit
  --json                 Print the source descriptor as JSON
  --download             Download after --list/--json instead of exiting
  --search <query>       Search YouTube/SoundCloud (and site search URLs)
  --adult                Include adult platforms in --search
  --telegram             Send a YouTube page link to @MegaSaverBot
                         instead of downloading locally
  --chapters             Download every detected YouTube chapter separately
  --chapter <n>          Download only chapter number n (1-based)

Choices:
  -q, --quality <id|#|label>   Quality by 1-based index, id, or label
  -f, --format <format>        mp4, m4a, ts, mp3, webm, ...
  -b, --bitrate <128k|256k|auto>  Spotify bitrate
  -o, --out <path>             Output file (direct media) or directory
  --out-dir <dir>              Output directory for YouTube/Spotify
  --cookies <file>             YouTube Music Premium cookies for spotDL 256k
  --cookies-from-browser <n>   Read cookies from chrome, firefox, edge, ...
  --player-client <list>       yt-dlp YouTube players to try (web_safari, tv, web)
  --user-auth                  spotDL Spotify login for private playlists
  --playlist                   Download a YouTube list from a watch URL
  --no-playlist                Force single YouTube video

Playlists and mixes:
  --select-tracks              Pick tracks interactively before downloading
  --tracks <selector>          Scripted selection: 1-5,8 | artist:Justice |
                               title:love | -title:remix | first:10 | duration:<5m
                               (join clauses with ";")
  --list-tracks                Print the playlist/mix entries and exit
  --track-limit <n>            Max entries to list (default 500)

Download:
  --concurrency <n>            HLS segment concurrency (default 6)
  --retries <n>                HLS segment retries (default 3)
  --referer <url>              Referer header for direct HLS/media requests
  --proxy <url>                Proxy for YouTube/Spotify native downloads
  --background                 Download detached; print the result in this console
  --no-background              Always keep the download in the foreground
  -y, --yes                    Skip confirmation prompts
  -h, --help                   Show this help

Queues and scheduling:
  <url> <url> ...              Multiple URLs run as a parallel queue
  --queue <file>               Queue file: URL [| outDir [| start [| end]]]
  --jobs <n>                   Parallel queue downloads (default 2, max 8)
  --start-at <time>            HH:MM, YYYY-MM-DD HH:MM, or +15m offsets
  --end-at <time>              Stop window: cancel running, skip pending

Examples:
  npm run cli -- https://cdn.example/master.m3u8
  stream-save https://cdn.example/master.m3u8 --quality 720p --format mp4 -o ./movie.mp4 -y
  stream-save https://www.youtube.com/watch?v=... -q 1080p -f mp4 --out-dir ~/Downloads -y
  stream-save https://www.youtube.com/watch?v=... --chapters -f mp3 --out-dir ~/Downloads -y
  stream-save https://www.youtube.com/watch?v=... --telegram
  stream-save --search "lofi mix" -f mp3 --out-dir ~/Downloads -y
  stream-save https://vimeo.com/123456789 -q 1080p -f mp4 --out-dir ~/Downloads -y
  stream-save https://open.spotify.com/playlist/... -f mp3 -b 128k --out-dir ~/Downloads -y
  stream-save https://cdn.example/master.m3u8 --list
  stream-save https://cdn.example/master.m3u8 --json
  stream-save https://a.test/v1 https://b.test/v2 --jobs 2 --out-dir ~/Downloads -y
  stream-save --queue nightly.txt --start-at 22:30 --end-at 06:00 -y
`;
  process.stdout.write(`${text.trimStart()}\n`);
}

export default {
  paint,
  createPrompter,
  ProgressBar,
  printHeader,
  printSourceJson,
  printWarnings,
  printResult,
  printHelp,
  defaultOptionLine,
  formatChoices,
  kindLabel,
  sourceHeading,
};
