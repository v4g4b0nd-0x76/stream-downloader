/**
 * Stream Save CLI/TUI entry point.
 *
 * Direct media (HLS/progressive) runs through the shared engine. YouTube and
 * Spotify run through the same Python native host the extension uses, via
 * engine/native-node.js.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  inspectSource,
  pickQuality,
  pickFormat,
  pickSpotifyBitrate,
} from '../engine/source.js';
import { downloadHls, inspectPlaylist } from '../engine/hls.js';
import {
  openProgressive,
  suggestProgressiveFilename,
} from '../engine/progressive.js';
import { createNodeNativeBridge } from '../engine/native-node.js';
import {
  formatBytes,
  formatBitrate,
  formatDuration,
} from '../engine/format.js';
import { estimateHlsBytes } from '../lib/size.js';
import { canHandoffSource, telegramDeepLink } from '../lib/telegram.js';
import { parseArgs } from './args.js';
import { copyToClipboard, openExternal } from './telegram.js';
import {
  createPrompter,
  ProgressBar,
  printHeader,
  printSourceJson,
  printWarnings,
  printResult,
  printHelp,
  paint,
  sourceHeading,
} from './tui.js';

const FORMAT_LABELS = {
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
 * Inject a Referer (or other headers) into every engine fetch.
 * @param {Record<string,string>} headers
 * @returns {typeof fetch}
 */
function makeFetch(headers = {}) {
  if (!headers || Object.keys(headers).length === 0) return fetch;
  return (input, init = {}) =>
    fetch(input, {
      ...init,
      headers: { ...headers, ...(init.headers || {}) },
    });
}

/**
 * @param {string} title
 */
function sanitizeBase(title) {
  return (
    String(title || 'video')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90) || 'video'
  );
}

/**
 * @param {object} source
 * @param {string} format
 */
function hlsExtension(source, format) {
  if (source.segmentFormat === 'ts') return 'ts';
  if (source.segmentFormat === 'fmp4') {
    return format === 'm4a' || format === 'mp3' ? 'm4a' : 'mp4';
  }
  if (format === 'ts') return 'ts';
  if (format === 'mp4') return 'mp4';
  if (format === 'm4a' || format === 'mp3') return 'm4a';
  return 'bin';
}

/**
 * @param {string} value
 */
function expandHome(value) {
  const raw = String(value || '');
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

/**
 * @param {string} out
 * @param {string} suggested
 */
function resolveDirectOut(out, suggested, outDir = '') {
  out = expandHome(out);
  outDir = expandHome(outDir);
  if (!out && outDir) {
    return path.resolve(outDir, suggested);
  }
  if (!out) return path.resolve(process.cwd(), suggested);
  const resolved = path.resolve(out);
  const isDir =
    out.endsWith('/') ||
    out.endsWith(path.sep) ||
    (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory());
  return isDir ? path.join(resolved, suggested) : resolved;
}

/**
 * @param {object} opts
 */
function resolveNativeOutDir(opts) {
  let candidate = expandHome(opts.outDir);
  if (!candidate && opts.out) {
    const resolved = path.resolve(expandHome(opts.out));
    candidate =
      fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
        ? resolved
        : path.dirname(resolved);
  }
  return path.resolve(candidate || path.join(os.homedir(), 'Downloads'));
}

/**
 * @param {object} source
 */
function formatOptions(source) {
  return (source.formats || []).map((format) => ({
    id: format,
    label: FORMAT_LABELS[format] || format.toUpperCase(),
  }));
}

/**
 * @param {object} source
 * @param {object} opts
 * @param {object} prompter
 * @param {boolean} canPrompt
 */
async function chooseFormat(source, opts, prompter, canPrompt) {
  if (opts.format) return pickFormat(source, opts.format);
  const options = formatOptions(source);
  if (canPrompt && options.length > 1) {
    const chosen = await prompter.select({
      title: 'Format',
      options,
      defaultIndex: 0,
    });
    return chosen.id;
  }
  return source.formats[0];
}

/**
 * @param {object} source
 * @param {object} opts
 * @param {object} prompter
 * @param {boolean} canPrompt
 */
async function chooseQuality(source, opts, prompter, canPrompt) {
  if (opts.quality) {
    const quality = pickQuality(source, opts.quality);
    if (!quality) {
      throw new Error(
        `Unknown quality "${opts.quality}". Available: ${source.qualities
          .map((q, i) => `${i + 1}) ${q.label}`)
          .join(', ')}`,
      );
    }
    return quality;
  }
  if (canPrompt && source.qualities.length > 1) {
    return prompter.select({
      title: 'Quality',
      options: source.qualities,
      defaultIndex: 0,
    });
  }
  return source.qualities[0];
}

/**
 * @param {object} source
 * @param {object} opts
 * @param {object} prompter
 * @param {boolean} canPrompt
 */
async function chooseYouTube(source, opts, prompter, canPrompt) {
  const format = await chooseFormat(source, opts, prompter, canPrompt);
  if (!['mp4', 'mp3'].includes(format)) {
    throw new Error('YouTube supports mp4 (video) and mp3 (audio)');
  }

  let quality = null;
  if (format !== 'mp3') {
    quality = await chooseQuality(source, opts, prompter, canPrompt);
  }

  if (
    opts.playlist === true &&
    source.kind !== 'youtube-playlist' &&
    !source.hasPlaylist
  ) {
    throw new Error('This YouTube URL has no playlist parameter');
  }

  const downloadPlaylist =
    opts.playlist === false
      ? false
      : source.kind === 'youtube-playlist' ||
        (opts.playlist === true && !!source.hasPlaylist);

  return {
    format,
    qualityId: quality?.id || '',
    downloadPlaylist,
    bitrate: '',
  };
}

/**
 * @param {object} source
 * @param {object} opts
 * @param {object} prompter
 * @param {boolean} canPrompt
 */
async function chooseSpotify(source, opts, prompter, canPrompt) {
  const format = await chooseFormat(source, opts, prompter, canPrompt);
  const hasCookies = Boolean(opts.cookies);

  let bitrates =
    format === 'flac'
      ? [{ id: 'auto', label: 'Lossless', requiresCookies: false }]
      : (source.bitrates || []).filter(
          (b) => !b.requiresCookies || hasCookies,
        );

  if (!bitrates.length) {
    throw new Error('No usable Spotify bitrate options');
  }

  let bitrate;
  if (format === 'flac') {
    bitrate = { id: 'auto', label: 'Lossless' };
  } else if (opts.bitrate) {
    if (String(opts.bitrate).toLowerCase() === '256k' && !hasCookies) {
      throw new Error(
        '256 kbps requires --cookies <file> (YouTube Music Premium cookies)',
      );
    }
    bitrate = pickSpotifyBitrate(source, opts.bitrate, hasCookies);
  } else if (canPrompt && bitrates.length > 1) {
    bitrate = await prompter.select({
      title: 'Bitrate',
      options: bitrates,
      defaultIndex: 0,
    });
  } else {
    bitrate = bitrates[0];
  }

  return {
    format,
    qualityId: '',
    downloadPlaylist: false,
    bitrate: bitrate?.id || '128k',
  };
}

/**
 * @param {object} source
 * @param {object} quality
 * @param {typeof fetch} fetchImpl
 */
async function inspectSelectedHls(source, quality, fetchImpl, signal) {
  if (source.type === 'master' && quality?.id && quality.id !== 'auto') {
    const info = await inspectPlaylist(quality.id, fetchImpl, signal);
    const duration = info.durationApprox || 0;
    const size = estimateHlsBytes(quality.bandwidth, duration);
    return { info, duration, size };
  }
  return {
    info: null,
    duration: source.duration || 0,
    size: 0,
  };
}

/**
 * @param {object} options
 */
async function runDirect(options) {
  const { source, choice, opts, prompter, signal, fetchImpl } = options;
  const bar = new ProgressBar({ interactive: opts.interactive });

  if (source.kind === 'progressive') {
    const opened = await openProgressive(source.url, { fetchImpl, signal });
    const suggested = suggestProgressiveFilename(
      source.url,
      opened.contentType || source.contentType,
    );
    const outPath = resolveDirectOut(opts.out, suggested, opts.outDir);

    if (!opened.response.body) {
      throw new Error('The server returned no readable body');
    }

    if (opts.interactive) {
      const ok = await prompter.confirm(`Download to ${outPath}?`);
      if (!ok) return { cancelled: true };
    } else if (!opts.yes) {
      throw new Error('Refusing to download without --yes in non-interactive mode');
    }

    bar.start('Starting media download…');
    await fs.promises.mkdir(path.dirname(outPath), { recursive: true });

    let loaded = 0;
    const startedAt = Date.now();
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        loaded += chunk.length;
        const elapsed = Math.max(0.001, (Date.now() - startedAt) / 1000);
        bar.update({
          phase: 'download',
          loaded,
          total: opened.sizeBytes || undefined,
          percent: opened.sizeBytes ? (loaded / opened.sizeBytes) * 100 : 0,
          speedBps: loaded / elapsed,
          message: opened.sizeBytes
            ? `Downloading… ${loaded}/${opened.sizeBytes} bytes`
            : `Downloading… ${loaded} bytes`,
        });
        callback(null, chunk);
      },
    });

    await pipeline(
      Readable.fromWeb(opened.response.body),
      counter,
      fs.createWriteStream(outPath),
      { signal },
    );

    bar.finish(`Saved ${formatBytes(loaded)}`);
    printResult(
      {
        ok: true,
        kind: 'progressive',
        path: outPath,
        bytes: loaded,
        contentType: opened.contentType,
      },
      opts.json,
    );
    return { path: outPath, bytes: loaded };
  }

  const quality = choice.quality || source.qualities[0];
  const extension = hlsExtension(source, choice.format);
  const suggested = `${sanitizeBase(source.title)}.${extension}`;
  const outPath = resolveDirectOut(opts.out, suggested, opts.outDir);

  const detail = await inspectSelectedHls(source, quality, fetchImpl, signal);
  const facts = [];
  if (detail.duration) facts.push(`duration ${formatDuration(detail.duration)}`);
  if (detail.size) {
    facts.push(
      `estimated ${formatBytes(detail.size)} at ${formatBitrate(quality.bandwidth)}`,
    );
  }
  if (facts.length) {
    process.stderr.write(`\n  ${paint('dim', facts.join(' · '))}\n`);
  }

  if (opts.interactive) {
    const ok = await prompter.confirm(`Download to ${outPath}?`);
    if (!ok) return { cancelled: true };
  } else if (!opts.yes) {
    throw new Error('Refusing to download without --yes in non-interactive mode');
  }

  bar.start('Preparing HLS download…');
  const result = await downloadHls({
    masterUrl: source.url,
    selectedVariantUrl: quality.id === 'auto' ? undefined : quality.id,
    format: choice.format,
    concurrency: opts.concurrency,
    retries: opts.retries,
    filename: path.basename(outPath),
    onProgress: (progress) => bar.update(progress),
    fetchImpl,
    signal,
  });

  const actualExt = path.extname(result.filename).slice(1).toLowerCase();
  const wantedExt = path.extname(outPath).slice(1).toLowerCase();
  if (actualExt && wantedExt && actualExt !== wantedExt) {
    printWarnings([
      `Output extension .${wantedExt} does not match the assembled .${actualExt} file.`,
    ]);
  }

  await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
  await pipeline(
    Readable.fromWeb(result.blob.stream()),
    fs.createWriteStream(outPath),
    { signal },
  );

  bar.finish(`Saved ${formatBytes(result.bytes)}`);
  printWarnings(result.warnings || []);
  printResult(
    {
      ok: true,
      kind: 'hls',
      path: outPath,
      bytes: result.bytes,
      format: result.format,
      segments: result.segmentCount,
      complete: result.complete,
      warnings: result.warnings || [],
    },
    opts.json,
  );
  return { path: outPath, bytes: result.bytes };
}

/**
 * @param {object} options
 */
async function runNative(options) {
  const { source, choice, opts, prompter, signal, native } = options;
  const bar = new ProgressBar({ interactive: opts.interactive });
  const info = await native.check();

  if (source.requiresNative === 'ytdlp' && !info.available) {
    throw new Error(
      'yt-dlp is not available to the native bridge. Install yt-dlp/ffmpeg and re-run ./scripts/install-host.sh.',
    );
  }
  if (source.requiresNative === 'spotdl' && !info.spotdl) {
    throw new Error(
      'spotDL is not available. Install it with `pipx install spotdl`, then re-run ./scripts/install-host.sh.',
    );
  }

  process.stderr.write(
    `\n  ${paint(
      'dim',
      `native  yt-dlp ${info.version || 'ready'} · spotDL ${
        info.spotdlVersion || 'not installed'
      } · ffmpeg ${info.ffmpeg ? 'ready' : 'missing'}`,
    )}\n`,
  );
  for (const warning of info.ytdlpWarnings || []) {
    process.stderr.write(`  ${paint('amber', '!')} ${warning}\n`);
  }

  const outDir = resolveNativeOutDir(opts);
  if (opts.out && path.resolve(expandHome(opts.out)) !== outDir) {
    process.stderr.write(
      `  ${paint(
        'dim',
        'Native tools choose filenames from the source title; saving into the output directory.',
      )}\n`,
    );
  }
  process.stderr.write(`  ${paint('dim', `output  ${outDir}`)}\n`);

  if (opts.interactive) {
    const ok = await prompter.confirm(`Download into ${outDir}?`);
    if (!ok) return { cancelled: true };
  } else if (!opts.yes) {
    throw new Error('Refusing to download without --yes in non-interactive mode');
  }

  bar.start(
    source.kind === 'spotify' ? 'Starting spotDL job…' : 'Starting yt-dlp job…',
  );
  const jobId = `cli-${Date.now()}`;
  let result;

  if (source.kind === 'spotify') {
    result = await native.downloadSpotify(
      {
        jobId,
        url: source.url,
        format: choice.format,
        bitrate: choice.bitrate || '128k',
        outputDir: outDir,
        cookieFile: opts.cookies || '',
        userAuth: !!opts.userAuth,
        threads: opts.concurrency,
        proxy: opts.proxy || '',
      },
      { onProgress: (progress) => bar.update(progress), signal },
    );
  } else {
    result = await native.download(
      {
        jobId,
        url: source.url,
        format: choice.format,
        quality: choice.qualityId || '',
        downloadPlaylist: !!choice.downloadPlaylist,
        outputDir: outDir,
        proxy: opts.proxy || '',
      },
      { onProgress: (progress) => bar.update(progress), signal },
    );
  }

  const count = Number(result.count) || 1;
  const unit = source.kind === 'spotify' ? 'tracks' : 'files';
  bar.finish(
    `Saved ${count > 1 ? `${count} ${unit}` : result.filename || 'file'}`,
  );
  printResult(
    {
      ok: true,
      kind: source.kind,
      path: result.path || outDir,
      filename: result.filename || '',
      count,
      format: choice.format,
      bitrate: choice.bitrate || '',
    },
    opts.json,
  );
  return result;
}

/**
 * Copy a YouTube page URL and open @MegaSaverBot for a manual Telegram handoff.
 * The bot downloads server-side; no local file is produced.
 * @param {object} source
 * @param {ReturnType<typeof parseArgs>} opts
 */
async function runTelegramHandoff(source, opts) {
  if (!canHandoffSource(source)) {
    throw new Error(
      'The Telegram handoff only supports YouTube video and playlist links. ' +
        'MegaSaverBot does not handle Spotify or direct HLS/media URLs.',
    );
  }

  const link = source.url;
  const deepLink = telegramDeepLink(link);
  if (!deepLink) throw new Error('Could not build a Telegram link for this source');

  const copied = copyToClipboard(link);
  const opened = openExternal(deepLink);

  if (opts.json) {
    printResult(
      {
        ok: true,
        kind: 'telegram',
        bot: 'MegaSaverBot',
        link,
        deepLink,
        copied,
        opened,
      },
      true,
    );
    return;
  }

  process.stderr.write(`\n${paint('amber', '→')} Telegram handoff\n`);
  process.stderr.write(`  ${sourceHeading(source)}\n`);
  if (copied) process.stderr.write('  Link copied to clipboard.\n');
  else process.stderr.write(`  Link: ${link}\n`);
  process.stderr.write(
    '  Press send in the @MegaSaverBot chat. No file is saved locally.\n',
  );
  if (!opened) process.stderr.write(`  Open: ${deepLink}\n`);
  process.stdout.write(`${deepLink}\n`);
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${paint('red', '✖')} ${err.message}\n`);
    return 1;
  }

  if (opts.help) {
    printHelp();
    return 0;
  }

  const prompter = createPrompter();
  const controller = new AbortController();
  const onSigint = () => {
    process.stderr.write('\n');
    controller.abort();
  };
  process.once('SIGINT', onSigint);

  const native = createNodeNativeBridge();
  const headers = opts.referer ? { Referer: opts.referer } : {};
  const fetchImpl = makeFetch(headers);

  try {
    if (!opts.url) {
      if (!opts.interactive) {
        throw new Error('A media URL is required in non-interactive mode');
      }
      opts.url = await prompter.ask('Media URL');
    }

    const source = await inspectSource(opts.url, { fetchImpl, headers });

    if (opts.json && !opts.download && !opts.telegram) {
      printSourceJson(source, true);
      return 0;
    }
    if (opts.list) {
      printSourceJson(source, false);
      if (!opts.download && !opts.telegram) return 0;
    }
    if (!opts.list && !opts.json) {
      printHeader(source);
    }

    const canPrompt = opts.interactive && !opts.list && !opts.json;
    let action = opts.telegram ? 'telegram' : 'download';

    if (!opts.telegram && !opts.download && canPrompt && canHandoffSource(source)) {
      const picked = await prompter.select({
        title: 'Action',
        options: [
          { id: 'download', label: 'Download locally' },
          {
            id: 'telegram',
            label: 'Send to @MegaSaverBot',
            detail: 'no local save',
          },
        ],
        defaultIndex: 0,
      });
      action = picked.id;
    }

    if (action === 'telegram') {
      await runTelegramHandoff(source, opts);
      return 0;
    }

    let choice;

    if (source.kind === 'spotify') {
      choice = await chooseSpotify(source, opts, prompter, canPrompt);
    } else if (source.kind === 'youtube' || source.kind === 'youtube-playlist') {
      choice = await chooseYouTube(source, opts, prompter, canPrompt);
    } else {
      choice = {
        quality: await chooseQuality(source, opts, prompter, canPrompt),
        format: await chooseFormat(source, opts, prompter, canPrompt),
        bitrate: '',
      };
    }

    if (source.requiresNative) {
      await runNative({
        source,
        choice,
        opts,
        prompter,
        signal: controller.signal,
        native,
      });
    } else {
      await runDirect({
        source,
        choice,
        opts,
        prompter,
        signal: controller.signal,
        fetchImpl,
      });
    }

    return 0;
  } catch (err) {
    const message = err?.message || String(err);
    if (
      err?.name === 'AbortError' ||
      /cancelled|aborted/i.test(message)
    ) {
      process.stderr.write(`\n${paint('dim', 'Cancelled.')}\n`);
      return 130;
    }
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: message }, null, 2)}\n`,
      );
    }
    process.stderr.write(`${paint('red', '✖')} ${message}\n`);
    return 1;
  } finally {
    process.off('SIGINT', onSigint);
    prompter.close();
  }
}

export default main;
