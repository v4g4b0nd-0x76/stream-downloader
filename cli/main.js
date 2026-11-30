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
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  inspectSource,
  pickQuality,
  pickQualityFrom,
  pickFormat,
  pickSpotifyBitrate,
} from '../engine/source.js';
import { searchSources } from '../engine/search.js';
import { isAudioFormat, qualitiesForFormat } from '../lib/platforms.js';
import { downloadHls } from '../engine/hls.js';
import {
  suggestProgressiveFilename,
} from '../engine/progressive.js';
import { createNodeNativeBridge } from '../engine/native-node.js';
import {
  formatBytes,
  formatBitrate,
  formatDuration,
} from '../engine/format.js';
import { parseChapterDescription } from '../lib/chapters.js';
import { canHandoffSource, telegramDeepLink } from '../lib/telegram.js';
import { makeBrowserFetch } from '../lib/browser-fetch.js';
import { parseArgs } from './args.js';
import { copyToClipboard, openExternal } from './telegram.js';
import {
  parseQueueEntries,
  prepareQueue,
  runQueue,
  QueueView,
  printSchedule,
  printQueueSummary,
} from './queue.js';
import { parseWhen, formatStamp, formatUntil } from './schedule.js';
import { runTuiApp } from './app.js';
import {
  createQueueJobRunner,
  isBlockedError,
  safeNativeCheck,
  inspectSelectedHls,
  sanitizeBase,
  hlsExtension,
  openProgressiveResolved,
  sourceRefererHeaders,
  withFetchHeaders,
  buildBackgroundArgs,
} from './jobs.js';
import { resolveTrackSelection } from './tracks.js';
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
  FORMAT_LABELS,
} from './tui.js';

/**
 * Marks a detached background worker so it never prompts or re-spawns, and
 * stays quiet until the download finishes.
 */
const BACKGROUND_ENV = 'STREAM_SAVE_BACKGROUND_WORKER';

/** Silent stand-in for the progress bar inside a background worker. */
const SILENT_PROGRESS = Object.freeze({
  start() {},
  update() {},
  finish() {},
  fail() {},
});

/**
 * @returns {boolean}
 */
function isBackgroundWorker() {
  return process.env[BACKGROUND_ENV] === '1';
}

/**
 * Whether this download should run in a detached worker.
 *
 * @param {object} opts
 * @param {object} prompter
 * @returns {Promise<boolean>}
 */
async function resolveBackgroundChoice(opts, prompter) {
  if (opts.backgroundWorker) return false;
  if (opts.background === true) {
    if (!process.stdout.isTTY) {
      throw new Error(
        '--background needs an interactive terminal (stdout is not a TTY)',
      );
    }
    return true;
  }
  if (opts.background === false || !opts.interactive || opts.json) return false;
  return prompter.confirm('Run this download in the background?', false);
}

/**
 * Start the same download in a detached process that keeps writing to this
 * terminal, so the result appears here when it finishes.
 *
 * @param {object} options
 * @returns {import('node:child_process').ChildProcess}
 */
function spawnBackgroundDownload(options) {
  const entry = fileURLToPath(new URL('../bin/stream-save.js', import.meta.url));
  const child = spawn(process.execPath, [entry, ...buildBackgroundArgs(options)], {
    detached: true,
    stdio: ['ignore', process.stdout, process.stderr],
    env: { ...process.env, [BACKGROUND_ENV]: '1' },
  });
  child.unref();
  return child;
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
async function chooseQuality(source, opts, prompter, canPrompt, format = '') {
  const qualities = qualitiesForFormat(source, format);
  if (opts.quality) {
    const quality = pickQualityFrom(qualities, opts.quality);
    if (!quality) {
      throw new Error(
        `Unknown quality "${opts.quality}". Available: ${qualities
          .map((q, i) => `${i + 1}) ${q.label}`)
          .join(', ')}`,
      );
    }
    return quality;
  }
  if (canPrompt && qualities.length > 1) {
    return prompter.select({
      title: 'Quality',
      options: qualities,
      defaultIndex: 0,
    });
  }
  return qualities[0];
}

/**
 * Platform/generic links resolved by yt-dlp. Audio formats skip the video
 * quality menu; video formats expose the real heights read from metadata.
 *
 * @param {object} source
 * @param {object} opts
 * @param {object} prompter
 * @param {boolean} canPrompt
 */
async function choosePlatform(source, opts, prompter, canPrompt) {
  const format = await chooseFormat(source, opts, prompter, canPrompt);
  const quality = isAudioFormat(format)
    ? null
    : await chooseQuality(source, opts, prompter, canPrompt, format);
  return {
    format,
    qualityId: quality?.id || '',
    bitrate: '',
  };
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

  const downloadPlaylistDefault =
    opts.playlist === false
      ? false
      : source.kind === 'youtube-playlist' ||
        (opts.playlist === true && !!source.hasPlaylist);

  let downloadPlaylist = downloadPlaylistDefault;
  let selectTracks = false;

  const playlistCapable =
    source.kind === 'youtube-playlist' ||
    (source.kind === 'youtube' && !!source.hasPlaylist);

  if (
    canPrompt &&
    opts.playlist !== false &&
    !opts.tracks &&
    !opts.selectTracks &&
    !opts.listTracks &&
    playlistCapable
  ) {
    const options = [];
    if (source.kind === 'youtube') {
      options.push({ id: 'video', label: 'Just this video' });
    }
    options.push({ id: 'all', label: 'Download all tracks' });
    options.push({
      id: 'select',
      label: 'Select tracks…',
      detail: 'artist, title, regex, ranges',
    });
    const picked = await prompter.select({
      title: source.kind === 'youtube' ? 'This link is a mix' : 'Playlist',
      options,
      defaultIndex: 0,
    });
    if (picked.id === 'select') {
      downloadPlaylist = true;
      selectTracks = true;
    } else if (picked.id === 'video') {
      downloadPlaylist = false;
    } else {
      downloadPlaylist = true;
    }
  }

  if (opts.tracks || opts.selectTracks || opts.listTracks) {
    downloadPlaylist = true;
    if (opts.selectTracks) selectTracks = true;
  }

  return {
    format,
    qualityId: quality?.id || '',
    downloadPlaylist,
    selectTracks,
    playlistItems: '',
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
 * @param {object} options
 */
async function runDirect(options) {
  const { source, choice, opts, prompter, signal, fetchImpl, headers } = options;
  const isProgressive = source.kind === 'progressive';
  const quality = choice.quality || source.qualities[0];
  const suggested = isProgressive
    ? suggestProgressiveFilename(source.url, source.contentType || '')
    : `${sanitizeBase(source.title)}.${hlsExtension(source, choice.format)}`;
  const outPath = resolveDirectOut(opts.out, suggested, opts.outDir);

  if (opts.interactive) {
    const ok = await prompter.confirm(`Download to ${outPath}?`);
    if (!ok) return { cancelled: true };
  } else if (!opts.yes) {
    throw new Error('Refusing to download without --yes in non-interactive mode');
  }

  if (await resolveBackgroundChoice(opts, prompter)) {
    const child = spawnBackgroundDownload({ source, choice, outPath, headers });
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: true, background: true, pid: child.pid, path: outPath })}\n`,
      );
    } else {
      process.stderr.write(
        `${paint('amber', '↗')} background download started (pid ${child.pid})\n`,
      );
      process.stderr.write(
        `  ${paint('dim', `the result prints here when it finishes: ${outPath}`)}\n`,
      );
    }
    return { background: true, path: outPath, pid: child.pid };
  }

  const bar = opts.backgroundWorker
    ? SILENT_PROGRESS
    : new ProgressBar({ interactive: opts.interactive });
  const refererHeaders = sourceRefererHeaders(source, headers);
  const mediaFetch = refererHeaders
    ? withFetchHeaders(fetchImpl, refererHeaders)
    : fetchImpl;

  if (isProgressive) {
    const { opened } = await openProgressiveResolved(source, quality, {
      fetchImpl: mediaFetch,
      headers,
      signal,
    });

    if (!opened.response.body) {
      throw new Error('The server returned no readable body');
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
    if (!opts.backgroundWorker) {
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
    }
    return { path: outPath, bytes: loaded };
  }

  const detail = await inspectSelectedHls(source, quality, mediaFetch, signal);
  const facts = [];
  if (detail.duration) facts.push(`duration ${formatDuration(detail.duration)}`);
  if (detail.size) {
    facts.push(
      `estimated ${formatBytes(detail.size)} at ${formatBitrate(quality.bandwidth)}`,
    );
  }
  if (facts.length && !opts.backgroundWorker) {
    process.stderr.write(`\n  ${paint('dim', facts.join(' · '))}\n`);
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
    fetchImpl: mediaFetch,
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
  if (!opts.backgroundWorker) {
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
  }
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
      } · ffmpeg ${info.ffmpeg ? 'ready' : 'missing'} · js ${
        info.jsRuntime || 'missing'
      }`,
    )}\n`,
  );
  for (const warning of info.ytdlpWarnings || []) {
    process.stderr.write(`  ${paint('amber', '!')} ${warning}\n`);
  }

  const canPrompt = opts.interactive && !opts.json && !opts.list;
  let playlistItems = '';
  const trackChoice = await resolveTrackSelection({
    source,
    opts,
    choice,
    prompter,
    native,
    signal,
    canPrompt,
  });
  if (trackChoice?.listed) return { listed: true };
  if (trackChoice?.cancelled) return { cancelled: true };
  if (trackChoice) {
    playlistItems = trackChoice.items || '';
    choice.downloadPlaylist = true;
    process.stderr.write(
      `  ${paint(
        'dim',
        `tracks  ${trackChoice.indices.length}/${trackChoice.playlist?.entries.length || trackChoice.indices.length} selected`,
      )}\n`,
    );
  }
  let chapters = [];
  let chapterMode = 'whole';

  if (source.kind === 'youtube') {
    process.stderr.write(`  ${paint('dim', 'fetching video metadata…')}\n`);
    const meta = await native.metadata(
      {
        jobId: `cli-${Date.now()}-meta`,
        url: source.url,
        proxy: opts.proxy || '',
        cookiesFromBrowser: opts.cookiesFromBrowser || '',
        playerClient: opts.playerClient || '',
      },
      { signal },
    );
    if (meta.title) source.title = meta.title;
    if (Number(meta.duration) > 0) source.duration = Number(meta.duration);
    chapters = (meta.chapters || [])
      .map((chapter) => ({
        start: Number(chapter.start) || 0,
        end: Number(chapter.end) || 0,
        title: String(chapter.title || '').trim(),
      }))
      .filter((chapter) => chapter.title && chapter.start >= 0);
    if (chapters.length < 2) {
      chapters = parseChapterDescription(
        meta.description || '',
        source.duration || 0,
      );
    }

    if (Number(meta.formatCount) === 0) {
      process.stderr.write(
        `  ${paint('amber', '!')} metadata found no downloadable formats ` +
          '(often a region/rights block) — attempting anyway; the download ' +
          'error explains the block if it persists.\n',
      );
    }

    if (opts.chapters || opts.chapter) {
      if (chapters.length < 2) {
        throw new Error('No chapters were detected for this video.');
      }
    }

    if (opts.chapters) {
      chapterMode = 'all';
    } else if (opts.chapter) {
      const n = Number(opts.chapter);
      if (n > chapters.length) {
        throw new Error(
          `Chapter ${n} does not exist; this video has ${chapters.length} chapters.`,
        );
      }
      chapterMode = 'single';
    } else if (chapters.length >= 2 && canPrompt) {
      const picked = await prompter.select({
        title: `Chapters (${chapters.length})`,
        options: [
          { id: 'whole', label: 'Download the whole video' },
          {
            id: 'chapters',
            label: `Download ${chapters.length} chapters separately`,
            detail: 'separate files',
          },
        ],
        defaultIndex: 0,
      });
      chapterMode = picked.id === 'chapters' ? 'all' : 'whole';
    }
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

  if (canPrompt) {
    const ok = await prompter.confirm(`Download into ${outDir}?`);
    if (!ok) return { cancelled: true };
  } else if (!opts.yes) {
    throw new Error('Refusing to download without --yes in non-interactive mode');
  }

  if (chapterMode !== 'whole') {
    const selected =
      chapterMode === 'single'
        ? [chapters[Number(opts.chapter) - 1]]
        : chapters;
    const results = [];
    let failed = 0;
    let skipped = 0;

    for (let i = 0; i < selected.length; i += 1) {
      const chapter = selected[i];
      bar.start(
        `Chapter ${i + 1}/${selected.length} · ${formatDuration(chapter.start) || '0s'} · ${chapter.title}`,
      );
      try {
        const result = await native.download(
          {
            jobId: `cli-${Date.now()}-${i}`,
            url: source.url,
            format: choice.format,
            quality: choice.qualityId || '',
            formatId:
              source.kind === 'platform' || source.kind === 'generic'
                ? choice.qualityId || ''
                : '',
            downloadPlaylist: false,
            outputDir: outDir,
            proxy: opts.proxy || '',
            cookiesFromBrowser: opts.cookiesFromBrowser || '',
            playerClient: opts.playerClient || '',
            title: source.title || '',
            chapterTitle: chapter.title,
            sectionStart: chapter.start,
            sectionEnd: chapter.end,
            chapterIndex: i,
          },
          { onProgress: (progress) => bar.update(progress), signal },
        );
        results.push(result);
        bar.finish(`Saved ${result.filename || `chapter ${i + 1}`}`);
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          /cancelled|aborted/i.test(err?.message || '')
        ) {
          throw err;
        }
        failed += 1;
        bar.fail(`Chapter ${i + 1} failed: ${err.message}`);
        if (isBlockedError(err.message)) {
          skipped = selected.length - i - 1;
          process.stderr.write(
            `\n  ${paint('red', '✖')} Blocked in your region by the rights holder — stopped early` +
              (skipped
                ? `, ${skipped} chapter${skipped === 1 ? '' : 's'} not attempted`
                : '') +
              '.\n',
          );
          break;
        }
      }
    }

    const summary = {
      ok: failed === 0,
      kind: 'youtube-chapters',
      path: outDir,
      count: results.length,
      failed,
      skipped,
      filenames: results
        .map((result) => result.filename)
        .filter(Boolean),
    };
    if (failed) process.exitCode = 1;
    printResult(summary, opts.json);
    return summary;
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
        cookiesFromBrowser: opts.cookiesFromBrowser || '',
        playerClient: opts.playerClient || '',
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
        formatId:
          source.kind === 'platform' || source.kind === 'generic'
            ? choice.qualityId || ''
            : '',
        downloadPlaylist: !!choice.downloadPlaylist,
        playlistItems,
        outputDir: outDir,
        proxy: opts.proxy || '',
        cookiesFromBrowser: opts.cookiesFromBrowser || '',
        playerClient: opts.playerClient || '',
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
 * Queue mode: multiple URLs / a queue file, parallel jobs, scheduled windows.
 * @param {ReturnType<typeof parseArgs>} opts
 * @param {object} deps
 */
async function runQueueMode(opts, { prompter, native, fetchImpl, headers, signal }) {
  const entries = parseQueueEntries({ urls: opts.urls, queueFile: opts.queue });
  const startAtMs = opts.startAt ? parseWhen(opts.startAt) : 0;
  const endAtMs = opts.endAt ? parseWhen(opts.endAt) : 0;
  const prepared = prepareQueue(entries, {
    baseDir: opts.outDir || '~/Downloads',
    startAt: startAtMs,
    endAt: endAtMs,
  });

  printSchedule(prepared, { nowMs: Date.now(), jobs: opts.jobs });

  if (opts.interactive && !opts.yes) {
    const ok = await prompter.confirm(
      `Start ${prepared.length} download${prepared.length === 1 ? '' : 's'} (${opts.jobs} in parallel)?`,
    );
    if (!ok) return 130;
  } else if (!opts.yes) {
    throw new Error('Refusing to download without --yes in non-interactive mode');
  }

  const nativeInfo = await safeNativeCheck(native);
  if (nativeInfo.version || nativeInfo.spotdlVersion) {
    process.stderr.write(
      `  ${paint(
        'dim',
        `native  yt-dlp ${nativeInfo.version || 'ready'} · spotDL ${
          nativeInfo.spotdlVersion || 'not installed'
        } · ffmpeg ${nativeInfo.ffmpeg ? 'ready' : 'missing'} · js ${
          nativeInfo.jsRuntime || 'missing'
        }`,
      )}\n`,
    );
  }

  const runJob = createQueueJobRunner({ opts, native, fetchImpl, headers, nativeInfo });
  const view = new QueueView({ interactive: opts.interactive && !opts.json });
  for (const entry of prepared) {
    view.label(entry.index, entry.url, entry.outDir);
  }

  let summary;
  try {
    summary = await runQueue(prepared, {
      jobs: opts.jobs,
      endAt: endAtMs,
      signal,
      runJob,
      onEvent: (event) => view.update(event),
    });
  } finally {
    view.close();
  }

  printQueueSummary(summary, opts.json);
  if (summary.tally.failed > 0) process.exitCode = 1;
  return signal.aborted ? 130 : 0;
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

  const backgroundWorker = isBackgroundWorker();
  const startedAt = Date.now();
  if (backgroundWorker) {
    opts.interactive = false;
    opts.background = false;
    opts.backgroundWorker = true;
    // The terminal may close while the detached download is still running.
    process.stdout.on('error', () => {});
    process.stderr.on('error', () => {});
  }

  // The prompter owns a terminal-mode readline interface that would redraw
  // every keypress over the TUI's raw-mode screen, so it is created only for
  // the classic flows.
  let prompter = null;
  const getPrompter = () => {
    if (!prompter) prompter = createPrompter();
    return prompter;
  };
  const controller = new AbortController();
  const onSigint = () => {
    process.stderr.write('\n');
    controller.abort();
  };
  process.once('SIGINT', onSigint);

  const native = createNodeNativeBridge();
  const headers = opts.referer ? { Referer: opts.referer } : {};
  const fetchImpl = makeBrowserFetch(headers);

  try {
    const wantsTui =
      opts.interactive &&
      !opts.cli &&
      !opts.json &&
      !opts.list &&
      !opts.telegram &&
      !opts.chapters &&
      !opts.chapter &&
      !opts.background &&
      !opts.search;
    if (wantsTui) {
      try {
        return await runTuiApp(opts, {
          native,
          fetchImpl,
          headers,
          signal: controller.signal,
        });
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          /cancelled|aborted/i.test(err?.message || '')
        ) {
          process.stderr.write(`\n${paint('dim', 'Cancelled.')}\n`);
          return 130;
        }
        process.stderr.write(
          `${paint('amber', '!')} TUI unavailable (${err.message}); falling back to prompts.\n`,
        );
      }
    }

    if (opts.queue || opts.urls.length > 1) {
      return await runQueueMode(opts, {
        prompter: getPrompter(),
        native,
        fetchImpl,
        headers,
        signal: controller.signal,
      });
    }

    prompter = getPrompter();

    if (opts.search) {
      process.stderr.write(
        `  ${paint('dim', `searching across platforms for “${opts.search}”…`)}\n`,
      );
      const results = await searchSources(opts.search, {
        native,
        limit: 10,
        includeAdult: opts.adult,
        signal: controller.signal,
      });
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
        return results.length ? 0 : 1;
      }
      if (!results.length) {
        throw new Error(`No results for "${opts.search}"`);
      }
      results.forEach((result, index) => {
        const meta = [result.platformLabel, formatDuration(result.duration)]
          .filter(Boolean)
          .join(' · ');
        process.stderr.write(
          `  ${paint('bold', `${index + 1})`)} ${result.title}${
            meta ? `  ${paint('dim', meta)}` : ''
          }\n     ${paint('gray', result.url)}\n`,
        );
      });
      let picked = results[0];
      if (opts.interactive && !opts.yes) {
        picked = await prompter.select({
          title: `Results for "${opts.search}"`,
          options: results.map((result, index) => ({
            id: result.url,
            label: `${index + 1}) ${result.title}`,
            detail: result.platformLabel,
          })),
          defaultIndex: 0,
        });
      }
      opts.url = picked.url || picked.id;
      process.stderr.write(`  ${paint('dim', `selected ${opts.url}`)}\n`);
    }

    if (!opts.url) {
      if (!opts.interactive) {
        throw new Error('A media URL is required in non-interactive mode');
      }
      opts.url = await prompter.ask('Media URL');
    }

    const source = await inspectSource(opts.url, {
      fetchImpl,
      headers,
      native,
      proxy: opts.proxy || '',
      cookiesFromBrowser: opts.cookiesFromBrowser || '',
      playerClient: opts.playerClient || '',
    });

    if (opts.background && source.requiresNative) {
      throw new Error(
        '--background supports direct HLS/progressive downloads only',
      );
    }

    if ((opts.chapters || opts.chapter) && source.kind !== 'youtube') {
      throw new Error(
        'Chapter downloads are only available for a single YouTube video.',
      );
    }

    if (
      opts.json &&
      !opts.download &&
      !opts.telegram &&
      !opts.chapters &&
      !opts.chapter
    ) {
      printSourceJson(source, true);
      return 0;
    }
    if (opts.list) {
      printSourceJson(source, false);
      if (!opts.download && !opts.telegram && !opts.chapters && !opts.chapter) {
        return 0;
      }
    }
    if (!opts.list && !opts.json && !opts.backgroundWorker) {
      printHeader(source);
    }

    const canPrompt = opts.interactive && !opts.list && !opts.json;
    let action = opts.telegram ? 'telegram' : 'download';

    if (
      !opts.telegram &&
      !opts.download &&
      !opts.chapters &&
      !opts.chapter &&
      canPrompt &&
      canHandoffSource(source)
    ) {
      const picked = await getPrompter().select({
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
    } else if (source.kind === 'platform' || source.kind === 'generic') {
      choice = await choosePlatform(source, opts, prompter, canPrompt);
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
      const outcome = await runDirect({
        source,
        choice,
        opts,
        prompter,
        signal: controller.signal,
        fetchImpl,
        headers,
      });
      if (backgroundWorker && outcome?.path) {
        const elapsed = Math.max(0.001, (Date.now() - startedAt) / 1000);
        process.stdout.write(
          `${paint('green', '✔')} background download finished · ${outcome.path} · ${formatBytes(
            outcome.bytes,
          )} · ${formatDuration(elapsed)}\n`,
        );
      }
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
    const prefix = backgroundWorker ? 'background download failed: ' : '';
    process.stderr.write(`${paint('red', '✖')} ${prefix}${message}\n`);
    return 1;
  } finally {
    process.off('SIGINT', onSigint);
    prompter?.close();
  }
}

export default main;
