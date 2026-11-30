/**
 * Shared job execution for the CLI: the linear/queue flow and the full-screen
 * TUI both run downloads through createQueueJobRunner, so native payloads,
 * output directories, and chapter sections stay in one place.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  inspectSource,
  pickQuality,
  pickSpotifyBitrate,
} from '../engine/source.js';
import { isPlaylistSource, listPlaylist } from '../engine/playlist.js';
import {
  buildPlaylistItems,
  evaluateExpression,
} from '../lib/playlist-select.js';
import { downloadHls, inspectPlaylist } from '../engine/hls.js';
import {
  openProgressive,
  suggestProgressiveFilename,
} from '../engine/progressive.js';
import { estimateHlsBytes } from '../lib/size.js';

/**
 * @param {string} value
 */
export function expandHome(value) {
  const raw = String(value || '');
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

/**
 * @param {string} title
 */
export function sanitizeBase(title) {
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
export function hlsExtension(source, format) {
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
 * @param {object} source
 * @param {object} quality
 * @param {typeof fetch} fetchImpl
 * @param {AbortSignal} [signal]
 */
export async function inspectSelectedHls(source, quality, fetchImpl, signal) {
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
 * Native availability check that never blocks a queue of direct downloads.
 * @param {object} native
 */
export async function safeNativeCheck(native) {
  try {
    return await native.check();
  } catch {
    return { available: false, spotdl: false, spotdlVersion: '', ffmpeg: false };
  }
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {Record<string,string>} [headers]
 * @returns {typeof fetch}
 */
export function withFetchHeaders(fetchImpl, headers = {}) {
  if (!headers || Object.keys(headers).length === 0) return fetchImpl;
  return (input, init = {}) =>
    fetchImpl(input, { ...init, headers: { ...(init.headers || {}), ...headers } });
}

/**
 * Referer for a source resolved from a watch page, unless the caller already
 * set one (`--referer` wins).
 *
 * @param {object} source
 * @param {Record<string,string>} [headers]
 * @returns {Record<string,string>|null}
 */
export function sourceRefererHeaders(source, headers = {}) {
  if (headers?.Referer || headers?.referer) return null;
  const referer = source?.referer || source?.pageUrl || '';
  return referer ? { Referer: referer } : null;
}

/**
 * Open a progressive source, re-resolving its page once if the signed CDN URL
 * has expired (HTTP 403) since inspection.
 *
 * @param {object} source
 * @param {{ id?: string, height?: number }|null} quality
 * @param {{ fetchImpl?: typeof fetch, headers?: Record<string,string>, signal?: AbortSignal }} [options]
 * @returns {Promise<{ source: object, opened: object }>}
 */
export async function openProgressiveResolved(source, quality, options = {}) {
  const { fetchImpl = fetch, headers, signal } = options;
  const mediaUrl = quality?.id || source.url;

  try {
    return {
      source,
      opened: await openProgressive(mediaUrl, { fetchImpl, signal }),
    };
  } catch (err) {
    if (!source.pageUrl || !/HTTP 403\b/.test(String(err?.message || ''))) {
      throw err;
    }
    const fresh = await inspectSource(source.pageUrl, {
      fetchImpl,
      headers,
      signal,
    });
    const height = Number(quality?.height) || 0;
    const next =
      (height && fresh.qualities.find((q) => Number(q.height) === height)) ||
      fresh.qualities[0];
    const nextUrl = next?.id || fresh.url;
    if (nextUrl === mediaUrl) throw err;
    return {
      source: fresh,
      opened: await openProgressive(nextUrl, { fetchImpl, signal }),
    };
  }
}

/**
 * Arguments for a detached background worker. The watch page is passed instead
 * of the signed media URL when known, so the worker resolves a fresh token.
 *
 * @param {object} options
 * @param {object} options.source
 * @param {object} [options.choice]
 * @param {string} [options.outPath]
 * @param {Record<string,string>} [options.headers]
 * @returns {string[]}
 */
export function buildBackgroundArgs({
  source,
  choice = {},
  outPath = '',
  headers = {},
}) {
  const args = ['--cli', '--download', '--yes', '--no-background'];
  args.push(String(source.pageUrl || source.url));

  if (outPath) args.push('--out', outPath);
  if (choice.format) args.push('--format', choice.format);

  const label = String(choice.quality?.label || '').trim();
  if (label && !/^(original|auto|source)$/i.test(label)) {
    args.push('--quality', label);
  }

  const referer =
    headers?.Referer || headers?.referer || source.referer || source.pageUrl;
  if (referer) args.push('--referer', referer);

  return args;
}

/**
 * Build the per-entry download job used by the queue scheduler and the TUI.
 * Entry overrides (format/qualityId/bitrate/chapter/title) win over global
 * option defaults so chapter children inherit their parent's choices.
 *
 * @param {object} options
 */
export function createQueueJobRunner({ opts, native, fetchImpl, headers, nativeInfo }) {
  return async function runJob(entry, { signal, onProgress }) {
    const source = await inspectSource(entry.url, {
      fetchImpl,
      headers,
      native,
      proxy: opts.proxy || '',
      cookiesFromBrowser: opts.cookiesFromBrowser || '',
      playerClient: opts.playerClient || '',
    });
    const refererHeaders = sourceRefererHeaders(source, headers);
    const jobFetch = refererHeaders
      ? withFetchHeaders(fetchImpl, refererHeaders)
      : fetchImpl;
    await fs.promises.mkdir(entry.outDir, { recursive: true });
    const jobId = `job-${entry.index ?? 0}-${Date.now()}`;

    if (source.requiresNative === 'ytdlp' && !nativeInfo.available) {
      throw new Error(
        'yt-dlp is not available to the native bridge. Install yt-dlp/ffmpeg and re-run ./scripts/install-host.sh.',
      );
    }
    if (source.requiresNative === 'spotdl' && !nativeInfo.spotdl) {
      throw new Error(
        'spotDL is not available. Install it with `pipx install spotdl`, then re-run ./scripts/install-host.sh.',
      );
    }

    if (source.kind === 'spotify') {
      const format = entry.format || opts.format || source.formats[0];
      const hasCookies = Boolean(opts.cookies);
      let bitrate = '128k';
      if (entry.bitrate) {
        bitrate = entry.bitrate;
      } else if (format === 'flac') {
        bitrate = 'auto';
      } else if (opts.bitrate) {
        bitrate =
          pickSpotifyBitrate(source, opts.bitrate, hasCookies)?.id || '128k';
      } else {
        const usable = (source.bitrates || []).filter(
          (b) => !b.requiresCookies || hasCookies,
        );
        if (usable.length) bitrate = usable[0].id;
      }
      const result = await native.downloadSpotify(
        {
          jobId,
          url: source.url,
          format,
          bitrate,
          outputDir: entry.outDir,
          cookieFile: opts.cookies || '',
          userAuth: !!opts.userAuth,
          threads: opts.concurrency,
          proxy: opts.proxy || '',
          cookiesFromBrowser: opts.cookiesFromBrowser || '',
          playerClient: opts.playerClient || '',
        },
        { onProgress, signal },
      );
      return {
        path: result.path || entry.outDir,
        filename: result.filename || '',
        bytes: Number(result.bytes) || 0,
        count: Number(result.count) || 1,
      };
    }

    if (source.kind === 'youtube' || source.kind === 'youtube-playlist') {
      const format = entry.format || opts.format || 'mp4';
      if (!['mp4', 'mp3'].includes(format)) {
        throw new Error('YouTube supports mp4 (video) and mp3 (audio)');
      }
      let qualityId = '';
      if (format !== 'mp3') {
        const quality = entry.qualityId
          ? { id: entry.qualityId }
          : opts.quality
            ? pickQuality(source, opts.quality)
            : source.qualities[0];
        qualityId = quality?.id || 'best';
      }
      const chapter = entry.chapter || null;
      let playlistItems = entry.playlistItems || '';
      let downloadPlaylist =
        !chapter &&
        (entry.playlist !== undefined
          ? Boolean(entry.playlist)
          : source.kind === 'youtube-playlist' ||
            opts.playlist === true);

      if (!chapter && (opts.tracks || opts.selectTracks)) {
        if (opts.selectTracks) {
          throw new Error(
            '--select-tracks needs the interactive single-download flow; use --tracks "<selector>" for queues',
          );
        }
        if (!playlistItems) {
          if (!isPlaylistSource(source)) {
            throw new Error('--tracks only applies to playlist or mix links');
          }
          const playlist = await listPlaylist(source.url, {
            native,
            signal,
            proxy: opts.proxy || '',
            playerClient: opts.playerClient || '',
            cookiesFromBrowser: opts.cookiesFromBrowser || '',
            limit: opts.trackLimit || 500,
          });
          const resolved = evaluateExpression(opts.tracks, playlist.entries);
          if (resolved.error) throw new Error(resolved.error);
          if (!resolved.indices.length) {
            throw new Error(
              'No tracks matched --tracks; run --list-tracks to inspect the entries',
            );
          }
          playlistItems = buildPlaylistItems(resolved.indices);
          onProgress?.({
            phase: 'select',
            message: `${resolved.indices.length}/${playlist.entries.length} tracks selected`,
          });
        }
        downloadPlaylist = true;
      }
      if (playlistItems) downloadPlaylist = true;

      const result = await native.download(
        {
          jobId,
          url: source.url,
          format,
          quality: qualityId,
          downloadPlaylist,
          playlistItems,
          outputDir: entry.outDir,
          proxy: opts.proxy || '',
          cookiesFromBrowser: opts.cookiesFromBrowser || '',
          playerClient: opts.playerClient || '',
          ...(chapter
            ? {
                title: entry.title || '',
                chapterTitle: chapter.title,
                sectionStart: chapter.start,
                sectionEnd: chapter.end,
                chapterIndex: chapter.index ?? 0,
              }
            : {}),
        },
        { onProgress, signal },
      );
      return {
        path: result.path || entry.outDir,
        filename: result.filename || '',
        bytes: Number(result.bytes) || 0,
        count: Number(result.count) || 1,
      };
    }

    if (source.kind === 'platform' || source.kind === 'generic') {
      const format =
        entry.format || opts.format || source.defaultFormat || source.formats[0];
      const qualityId =
        entry.qualityId ||
        (opts.quality ? pickQuality(source, opts.quality)?.id || '' : '');
      const result = await native.download(
        {
          jobId,
          url: source.webpageUrl || source.url,
          format,
          formatId: qualityId || '',
          quality: /^\d{3,4}p$/.test(qualityId) ? qualityId : '',
          outputDir: entry.outDir,
          proxy: opts.proxy || '',
          cookiesFromBrowser: opts.cookiesFromBrowser || '',
          playerClient: opts.playerClient || '',
          title: entry.title || source.title || '',
          downloadPlaylist:
            entry.playlist !== undefined
              ? Boolean(entry.playlist)
              : opts.playlist === true,
          playlistItems: entry.playlistItems || '',
        },
        { onProgress, signal },
      );
      return {
        path: result.path || entry.outDir,
        filename: result.filename || '',
        bytes: Number(result.bytes) || 0,
        count: Number(result.count) || 1,
      };
    }

    if (source.kind === 'progressive') {
      const quality = entry.qualityId
        ? pickQuality(source, entry.qualityId) || { id: entry.qualityId }
        : source.qualities[0];
      const { opened } = await openProgressiveResolved(source, quality, {
        fetchImpl: jobFetch,
        headers,
        signal,
      });
      if (!opened.response.body) {
        throw new Error('The server returned no readable body');
      }
      const suggested = suggestProgressiveFilename(
        opened.url,
        opened.contentType || source.contentType,
      );
      const outPath = path.join(entry.outDir, suggested);
      let loaded = 0;
      const startedAt = Date.now();
      const counter = new Transform({
        transform(chunk, _encoding, callback) {
          loaded += chunk.length;
          const elapsed = Math.max(0.001, (Date.now() - startedAt) / 1000);
          onProgress({
            phase: 'download',
            loaded,
            total: opened.sizeBytes || undefined,
            percent: opened.sizeBytes ? (loaded / opened.sizeBytes) * 100 : 0,
            speedBps: loaded / elapsed,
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
      return { path: outPath, bytes: loaded, count: 1 };
    }

    const quality = entry.qualityId
      ? pickQuality(source, entry.qualityId) || { id: entry.qualityId }
      : opts.quality
        ? pickQuality(source, opts.quality)
        : source.qualities[0];
    const format = entry.format || opts.format || source.formats[0];
    const extension = hlsExtension(source, format);
    const filename = `${sanitizeBase(source.title)}.${extension}`;
    const result = await downloadHls({
      masterUrl: source.url,
      selectedVariantUrl: quality.id === 'auto' ? undefined : quality.id,
      format,
      concurrency: opts.concurrency,
      retries: opts.retries,
      filename,
      onProgress,
      fetchImpl: jobFetch,
      signal,
    });
    const outPath = path.join(entry.outDir, result.filename);
    await fs.promises.mkdir(entry.outDir, { recursive: true });
    await pipeline(
      Readable.fromWeb(result.blob.stream()),
      fs.createWriteStream(outPath),
      { signal },
    );
    return { path: outPath, bytes: result.bytes, count: 1 };
  };
}

/**
 * True when a download error means the rights holder blocked the media for
 * this network, so retrying other chapters of the same video is pointless.
 * @param {string} message
 * @returns {boolean}
 */
export function isBlockedError(message) {
  return /blocked in your region|claimed content|video unavailable/i.test(
    String(message || ''),
  );
}
