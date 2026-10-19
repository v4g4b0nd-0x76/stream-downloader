/**
 * HLS / m3u8 download engine (in-browser, no ffmpeg).
 *
 * Completeness guarantees:
 *   - VOD (#EXT-X-ENDLIST): every media segment (+ init map) is fetched; job fails on holes
 *   - Live (no ENDLIST): poll playlist and append new media-sequence segments until ENDLIST,
 *     cancel, or maxLiveSeconds
 *   - AES-128: every encrypted segment (and init) is decrypted; unsupported crypto fails the job
 *
 * Formats (zero-deps, portable):
 *   - fMP4/CMAF (.m4s + EXT-X-MAP) → concatenate init+segments → .mp4
 *   - MPEG-TS (.ts)                → concatenate segments → .ts
 */

import {
  parseM3u8,
  fetchAndParsePlaylist,
  formatVariantLabel,
} from '../lib/m3u8-parser.js';
import { fetchSegment, fetchSegmentsParallel } from './segment-fetcher.js';
import { buildOutput, suggestFilename } from './muxer.js';
import { createProgressTracker, formatTimeProgress } from './progress.js';
import { decryptAes128Segment, decryptSegmentsParallel, clearKeyCache } from './aes-decrypt.js';

/**
 * @typedef {import('../lib/m3u8-parser.js').ParsedPlaylist} ParsedPlaylist
 * @typedef {import('../lib/m3u8-parser.js').Segment} HlsSegment
 * @typedef {import('../lib/m3u8-parser.js').Variant} HlsVariant
 */

/**
 * Normalize parser byteRange ({ length, offset? }) → fetcher shape ({ offset, length }).
 * @param {{ length: number, offset?: number }|null|undefined} br
 * @returns {{ offset: number, length: number }|null}
 */
function toFetcherRange(br) {
  if (!br || !br.length) return null;
  return { offset: br.offset ?? 0, length: br.length };
}

/**
 * Stable identity for a media segment (media sequence + URL + byterange).
 * @param {HlsSegment} seg
 * @param {number} [fallbackSeq]
 */
export function segmentKey(seg, fallbackSeq = 0) {
  const seq = Number.isFinite(seg.mediaSequence) ? seg.mediaSequence : fallbackSeq;
  const br = seg.byteRange
    ? `${seg.byteRange.offset ?? 0}:${seg.byteRange.length}`
    : '';
  return `${seq}|${seg.url}|${br}`;
}

/**
 * Inspect a master or media playlist for the UI.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl=fetch]
 * @param {AbortSignal} [signal]
 */
export async function inspectPlaylist(url, fetchImpl = fetch, signal) {
  const parsed = await fetchAndParsePlaylist(url, fetchImpl, signal);
  const warnings = [];

  if (parsed.encrypted && !parsed.supportsAes128) {
    warnings.push(
      `Encrypted stream (${parsed.encryptionMethod || 'unknown'}) is not supported.`,
    );
  } else if (parsed.encrypted) {
    warnings.push('AES-128 encryption will be decrypted in-browser.');
  }
  if (parsed.isLive || (parsed.type === 'media' && !parsed.hasEndlist)) {
    warnings.push(
      'Live playlist (no #EXT-X-ENDLIST): will capture until the stream ends, you cancel, or the live time cap.',
    );
  }

  let durationApprox = 0;
  if (parsed.type === 'media') {
    durationApprox = parsed.segments.reduce((s, seg) => s + (seg.duration || 0), 0);
  }

  const variants =
    parsed.type === 'master'
      ? parsed.variants.map((v) => ({
          ...v,
          label: v.label || formatVariantLabel(v),
        }))
      : [];

  return {
    url: parsed.url || url,
    type: parsed.type,
    isLive: parsed.isLive,
    hasEndlist: parsed.hasEndlist,
    segmentFormat: parsed.segmentFormat,
    encrypted: parsed.encrypted,
    encryptionMethod: parsed.encryptionMethod ?? null,
    segmentCount: parsed.segments.length,
    durationApprox,
    variants,
    warnings,
  };
}

/**
 * Download an HLS stream to a Blob (full VOD, or live capture until ENDLIST / cap / cancel).
 *
 * @param {object} options
 * @param {string} [options.masterUrl]
 * @param {string} [options.mediaUrl]
 * @param {string} [options.playlistText]
 * @param {string} [options.selectedVariantUrl]
 * @param {'mp4'|'ts'|'auto'} [options.format='auto']
 * @param {number} [options.concurrency=6]
 * @param {number} [options.retries=3]
 * @param {number} [options.maxLiveSeconds=3600]
 * @param {AbortSignal} [options.signal]
 * @param {(p: object) => void} [options.onProgress]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.filename]
 * @param {boolean} [options.useFilePicker=false]
 * @returns {Promise<{
 *   blob: Blob,
 *   filename: string,
 *   mimeType: string,
 *   format: string,
 *   bytes: number,
 *   warnings: string[],
 *   segmentCount: number,
 *   complete: boolean,
 *   savedViaFilePicker?: boolean,
 * }>}
 */
export async function downloadHls(options = {}) {
  const {
    masterUrl,
    mediaUrl,
    playlistText,
    selectedVariantUrl,
    format = 'auto',
    concurrency = 6,
    retries = 3,
    maxLiveSeconds = 3600,
    signal,
    onProgress,
    fetchImpl = fetch,
    filename: preferredName,
    useFilePicker = false,
  } = options;

  const progress = createProgressTracker(onProgress);
  const warnings = [];

  progress.setPhase('inspect', 'Fetching playlist…');

  const entryUrl = mediaUrl || masterUrl || selectedVariantUrl;
  if (!entryUrl && !playlistText) {
    throw new Error('downloadHls requires masterUrl, mediaUrl, or playlistText');
  }

  /** @type {ParsedPlaylist} */
  let mediaPlaylist;

  if (playlistText && (mediaUrl || (!masterUrl && entryUrl))) {
    mediaPlaylist = parseM3u8(playlistText, mediaUrl || entryUrl || '');
  } else if (playlistText && masterUrl) {
    const master = parseM3u8(playlistText, masterUrl);
    mediaPlaylist = await resolveMediaPlaylist(master, {
      selectedVariantUrl,
      fetchImpl,
      signal,
      progress,
    });
  } else {
    const first = await fetchAndParsePlaylist(entryUrl, fetchImpl, signal);
    if (first.type === 'master') {
      mediaPlaylist = await resolveMediaPlaylist(first, {
        selectedVariantUrl,
        fetchImpl,
        signal,
        progress,
      });
    } else {
      mediaPlaylist = first;
    }
  }

  assertAes128Supported(mediaPlaylist);

  if (mediaPlaylist.encrypted) {
    warnings.push('Decrypting AES-128 with Web Crypto (no ffmpeg)…');
  }

  if (!mediaPlaylist.segments.length && mediaPlaylist.hasEndlist) {
    throw new Error('Media playlist has no segments to download');
  }

  const isLive = mediaPlaylist.isLive || !mediaPlaylist.hasEndlist;
  if (isLive) {
    warnings.push(
      'Live / sliding-window playlist — capturing until #EXT-X-ENDLIST, cancel, or live time cap.',
    );
  }

  clearKeyCache();

  const collection = await collectAndFetchAllSegments(mediaPlaylist, {
    fetchImpl,
    signal,
    progress,
    concurrency,
    retries,
    maxLiveSeconds,
    warnings,
    isLive,
  });

  const { segments, segmentBuffers, initBuf, complete, segmentFormat } = collection;

  if (!segments.length) {
    throw new Error('No segments collected for download');
  }

  // Completeness: every planned segment must have a non-empty buffer
  if (segmentBuffers.length !== segments.length) {
    throw new Error(
      `Segment count mismatch: expected ${segments.length}, got ${segmentBuffers.length}`,
    );
  }
  for (let i = 0; i < segmentBuffers.length; i++) {
    if (!segmentBuffers[i] || segmentBuffers[i].byteLength === 0) {
      throw new Error(`Segment ${i + 1}/${segments.length} missing or empty — refusing incomplete file`);
    }
  }

  let decryptedBuffers = segmentBuffers;
  if (segments.some((s) => s.key?.method === 'AES-128')) {
    progress.setPhase('decrypt', 'Decrypting AES-128 segments…');
    decryptedBuffers = await decryptSegmentsParallel(segmentBuffers, segments, {
      concurrency,
      fetchImpl,
      signal,
      onProgress: (done, total) => {
        progress.report({
          phase: 'decrypt',
          percent: total ? (done / total) * 100 : 0,
          message: `Decrypted ${done}/${total} segments`,
        });
      },
    });
    for (let i = 0; i < decryptedBuffers.length; i++) {
      if (!decryptedBuffers[i] || decryptedBuffers[i].byteLength === 0) {
        throw new Error(`Decrypted segment ${i + 1} is empty — refusing incomplete file`);
      }
    }
  }

  let totalBytes = initBuf?.byteLength || 0;
  for (const b of decryptedBuffers) totalBytes += b?.byteLength || 0;

  progress.setPhase('mux', 'Assembling full file…');

  const assembled = buildOutput({
    segmentFormat,
    preferred: format,
    init: initBuf,
    segments: decryptedBuffers,
  });

  if (assembled.warning) warnings.push(assembled.warning);

  const baseUrl =
    mediaPlaylist.url || mediaUrl || selectedVariantUrl || masterUrl || entryUrl || '';
  let filename = preferredName || suggestFilename(baseUrl, assembled.extension);
  if (!filename.toLowerCase().endsWith(`.${assembled.extension}`)) {
    filename = filename.replace(/\.[^.]+$/, '') + `.${assembled.extension}`;
  }

  const totalSegments = segments.length;
  progress.setPhase('done', `Ready · ${filename}`);
  progress.report({
    phase: 'done',
    loaded: totalSegments,
    total: totalSegments,
    percent: 100,
    message: complete
      ? `Complete · ${totalSegments} segments (${formatBytesLocal(assembled.bytes || totalBytes)})`
      : `Partial live capture · ${totalSegments} segments (${formatBytesLocal(assembled.bytes || totalBytes)})`,
  });

  /** @type {{ blob: Blob, filename: string, mimeType: string, format: string, bytes: number, warnings: string[], segmentCount: number, complete: boolean, savedViaFilePicker?: boolean }} */
  const result = {
    blob: assembled.blob,
    filename,
    mimeType: assembled.mimeType,
    format: assembled.format,
    bytes: assembled.bytes,
    warnings,
    segmentCount: totalSegments,
    complete,
  };

  if (useFilePicker) {
    const saved = await trySaveWithFilePicker(
      assembled.blob,
      filename,
      assembled.mimeType,
      signal,
    );
    if (saved) result.savedViaFilePicker = true;
  }

  return result;
}

/**
 * @param {ParsedPlaylist} playlist
 */
function assertAes128Supported(playlist) {
  if (!playlist.encrypted) return;
  const badSeg = playlist.segments.find((s) => s.key && s.key.method !== 'AES-128');
  const badInit =
    playlist.initSegment?.key && playlist.initSegment.key.method !== 'AES-128'
      ? playlist.initSegment.key
      : null;
  const method = badSeg?.key?.method || badInit?.method || playlist.encryptionMethod;
  if (badSeg || badInit || (method && method !== 'AES-128')) {
    throw new Error(
      `Encrypted HLS (${method || 'unknown'}) is not supported. ` +
        'AES-128 is decrypted in-browser (like ffmpeg); SAMPLE-AES / DRM are not.',
    );
  }
}

/**
 * Collect playlist segments (polling live until ENDLIST) and fetch every one.
 * @param {ParsedPlaylist} initial
 * @param {object} opts
 */
async function collectAndFetchAllSegments(initial, opts) {
  const {
    fetchImpl,
    signal,
    progress,
    concurrency,
    retries,
    maxLiveSeconds,
    warnings,
    isLive,
  } = opts;

  /** @type {Map<string, HlsSegment>} */
  const seen = new Map();
  /** @type {string[]} */
  const order = [];
  /** @type {Map<string, ArrayBuffer>} */
  const buffers = new Map();

  let playlist = initial;
  let segmentFormat = initial.segmentFormat;
  /** @type {ArrayBuffer|null} */
  let initBuf = null;
  let complete = !!initial.hasEndlist;
  const startedAt = Date.now();
  const playlistUrl = initial.url;

  if (initial.initSegment?.url) {
    progress.report({ phase: 'download', message: 'Downloading init segment…' });
    initBuf = await fetchSegment({
      uri: initial.initSegment.url,
      byterange: toFetcherRange(initial.initSegment.byteRange),
      signal,
      fetchImpl,
      retries,
    });
    progress.observeBytes(initBuf?.byteLength || 0);
    if (initial.initSegment.key?.method === 'AES-128') {
      progress.report({ phase: 'decrypt', message: 'Decrypting init segment…' });
      initBuf = await decryptAes128Segment(
        initBuf,
        initial.initSegment.key,
        fetchImpl,
        signal,
      );
    }
  }

  while (true) {
    throwIfAborted(signal);
    assertAes128Supported(playlist);

    if (playlist.segmentFormat && playlist.segmentFormat !== 'unknown') {
      segmentFormat = playlist.segmentFormat;
    }

    // If MAP appears later (rare), fetch once
    if (!initBuf && playlist.initSegment?.url) {
      initBuf = await fetchSegment({
        uri: playlist.initSegment.url,
        byterange: toFetcherRange(playlist.initSegment.byteRange),
        signal,
        fetchImpl,
        retries,
      });
      if (playlist.initSegment.key?.method === 'AES-128') {
        initBuf = await decryptAes128Segment(
          initBuf,
          playlist.initSegment.key,
          fetchImpl,
          signal,
        );
      }
    }

    const baseSeq = playlist.mediaSequence || 0;
    /** @type {HlsSegment[]} */
    const newcomers = [];
    playlist.segments.forEach((seg, i) => {
      const seq = Number.isFinite(seg.mediaSequence) ? seg.mediaSequence : baseSeq + i;
      const keyed = { ...seg, mediaSequence: seq };
      const key = segmentKey(keyed, seq);
      if (!seen.has(key)) {
        seen.set(key, keyed);
        order.push(key);
        newcomers.push(keyed);
      }
    });

    const playlistDuration = playlist.segments.reduce(
      (sum, seg) => sum + (Number(seg.duration) || 0),
      0,
    );
    if (playlist.hasEndlist && playlistDuration > 0) {
      progress.setMediaDuration(playlistDuration);
    }

    // Media time already stored from previous batches
    let mediaDownloaded = 0;
    for (const k of order) {
      if (buffers.has(k)) {
        mediaDownloaded += Number(seen.get(k)?.duration) || 0;
      }
    }
    progress.setMediaSeconds(mediaDownloaded);

    if (newcomers.length) {
      await fetchNewSegments(newcomers, {
        buffers,
        concurrency,
        signal,
        fetchImpl,
        retries,
        progress,
        isLive,
        knownTotal: playlist.hasEndlist ? order.length : undefined,
        downloadedCount: () => buffers.size,
        mediaSecondsBase: mediaDownloaded,
        mediaDurationTotal: playlist.hasEndlist ? playlistDuration : 0,
      });
    }

    if (playlist.hasEndlist) {
      complete = true;
      break;
    }

    // Live / sliding window
    const elapsedSec = (Date.now() - startedAt) / 1000;
    if (elapsedSec >= maxLiveSeconds) {
      complete = false;
      warnings.push(
        `Stopped live capture after ${maxLiveSeconds}s safety cap (${order.length} segments).`,
      );
      break;
    }

    mediaDownloaded = 0;
    for (const k of order) {
      if (buffers.has(k)) mediaDownloaded += Number(seen.get(k)?.duration) || 0;
    }
    progress.report({
      phase: 'download',
      loaded: buffers.size,
      total: Math.max(buffers.size, order.length),
      mediaSeconds: mediaDownloaded,
      message: `Capturing until stream ends… ${formatTimeProgress(mediaDownloaded)} · ${buffers.size} segments`,
    });

    const target = Number(playlist.targetDuration) || 2;
    const waitMs = Math.max(2000, Math.min(target * 1000, 10_000));
    await sleep(waitMs, signal);

    if (!playlistUrl) {
      throw new Error('Cannot refresh live playlist without a URL');
    }
    playlist = await fetchAndParsePlaylist(playlistUrl, fetchImpl, signal);
  }

  // Final VOD-style progress when complete
  if (complete && !isLive) {
    progress.setTotal(order.length);
    progress.setLoaded(order.length);
  }

  const segments = order.map((k) => seen.get(k));
  const segmentBuffers = order.map((k) => buffers.get(k));

  return {
    segments,
    segmentBuffers,
    initBuf,
    complete,
    segmentFormat,
  };
}

/**
 * @param {HlsSegment[]} newcomers
 * @param {object} ctx
 */
async function fetchNewSegments(newcomers, ctx) {
  const {
    buffers,
    concurrency,
    signal,
    fetchImpl,
    retries,
    progress,
    isLive,
    knownTotal,
    downloadedCount,
    mediaSecondsBase = 0,
    mediaDurationTotal = 0,
  } = ctx;

  const jobs = newcomers.map((seg, index) => ({
    uri: seg.url,
    byterange: toFetcherRange(seg.byteRange),
    index,
    key: segmentKey(seg, seg.mediaSequence),
    meta: seg,
  }));

  if (mediaDurationTotal > 0) {
    progress.setMediaDuration(mediaDurationTotal);
  }

  let batchDone = 0;
  let batchMediaSec = 0;
  const results = await fetchSegmentsParallel({
    segments: jobs,
    concurrency,
    signal,
    fetchImpl,
    retries,
    onSegment: (info) => {
      batchDone += 1;
      batchMediaSec += Number(info.duration) || 0;
      const loaded = downloadedCount() + batchDone;
      const mediaSeconds = mediaSecondsBase + batchMediaSec;
      if (knownTotal) progress.setTotal(knownTotal);
      progress.setLoaded(loaded);
      progress.setMediaSeconds(mediaSeconds);
      const timeLabel = formatTimeProgress(
        mediaSeconds,
        mediaDurationTotal || undefined,
      );
      progress.report({
        phase: 'download',
        loaded,
        total: knownTotal || loaded,
        mediaSeconds,
        mediaDuration: mediaDurationTotal || undefined,
        message: isLive
          ? `Capturing… ${timeLabel} · ${loaded} segments`
          : `Downloading… ${timeLabel} · ${loaded}/${knownTotal || '?'}`,
      });
    },
    onBytes: (bytes) => progress.observeBytes(bytes),
  });

  for (let i = 0; i < jobs.length; i++) {
    const buf = results[i];
    if (!buf || buf.byteLength === 0) {
      throw new Error(`Failed to download segment: ${jobs[i].uri}`);
    }
    buffers.set(jobs[i].key, buf);
  }
}

/**
 * Pick the highest-bandwidth media playlist that actually has segments (skip stubs).
 * @param {ParsedPlaylist} master
 * @param {object} opts
 */
export async function resolveMediaPlaylist(master, opts) {
  const { selectedVariantUrl, fetchImpl, signal, progress } = opts;

  if (!master.variants.length) {
    throw new Error('Master playlist has no variants');
  }

  if (selectedVariantUrl) {
    progress?.setPhase('inspect', 'Fetching selected media playlist…');
    const chosen = await fetchAndParsePlaylist(selectedVariantUrl, fetchImpl, signal);
    if (!chosen.segments.length && chosen.hasEndlist) {
      throw new Error('Selected variant has no segments');
    }
    return chosen;
  }

  // Already sorted highest bandwidth first by parser
  const candidates = master.variants;
  /** @type {ParsedPlaylist|null} */
  let best = null;
  let bestScore = -1;

  for (const variant of candidates) {
    progress?.report({
      phase: 'inspect',
      message: `Probing variant: ${variant.label || formatVariantLabel(variant)}`,
    });
    let pl;
    try {
      pl = await fetchAndParsePlaylist(variant.url, fetchImpl, signal);
    } catch {
      continue;
    }
    if (!pl.segments.length) continue;

    const duration = pl.segments.reduce((s, seg) => s + (seg.duration || 0), 0);
    const score =
      (pl.hasEndlist ? 1_000_000_000 : 0) +
      (variant.bandwidth || 0) +
      pl.segments.length * 1000 +
      duration;

    if (score > bestScore) {
      best = pl;
      bestScore = score;
    }

    // Highest-bandwidth variant with real segments + ENDLIST → take it immediately
    if (pl.hasEndlist && pl.segments.length > 0 && variant === candidates[0]) {
      progress?.report({
        phase: 'inspect',
        message: `Auto-selected complete variant: ${variant.label || formatVariantLabel(variant)}`,
      });
      return pl;
    }
  }

  if (!best) {
    throw new Error('No media playlist with real segments found among variants');
  }

  const label =
    candidates.find((v) => v.url === best.url)?.label ||
    formatVariantLabel(candidates.find((v) => v.url === best.url) || {});
  progress?.report({
    phase: 'inspect',
    message: `Auto-selected variant: ${label}`,
  });
  return best;
}

/**
 * Stream-write via File System Access API when available.
 * @param {Blob} blob
 * @param {string} filename
 * @param {string} mimeType
 * @param {AbortSignal} [signal]
 * @returns {Promise<boolean>}
 */
export async function trySaveWithFilePicker(blob, filename, mimeType, signal) {
  if (typeof globalThis.showSaveFilePicker !== 'function') {
    return false;
  }

  try {
    const ext = filename.includes('.') ? filename.split('.').pop() : 'bin';
    const handle = await globalThis.showSaveFilePicker({
      suggestedName: filename,
      types: [
        {
          description: 'Video',
          accept: { [mimeType || 'application/octet-stream']: [`.${ext}`] },
        },
      ],
    });

    throwIfAborted(signal);

    const writable = await handle.createWritable();
    try {
      await writable.write(blob);
      await writable.close();
    } catch (err) {
      try {
        await writable.abort();
      } catch {
        // ignore
      }
      throw err;
    }
    return true;
  } catch (err) {
    if (err?.name === 'AbortError') return false;
    if (String(err?.message || err).toLowerCase().includes('abort')) return false;
    return false;
  }
}

/**
 * @param {Blob} blob
 * @param {string} filename
 */
export function createDownloadObjectUrl(blob, filename) {
  if (typeof URL?.createObjectURL !== 'function') {
    throw new Error(
      'URL.createObjectURL is not available here (MV3 service worker). ' +
        'Use lib/save-download.js instead.',
    );
  }
  const objectUrl = URL.createObjectURL(blob);
  return {
    objectUrl,
    filename,
    revoke() {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Page-context helper: click an <a download>. Background should use
 * chrome.downloads.download({ url: objectUrl, filename }) instead.
 *
 * @param {Blob} blob
 * @param {string} filename
 * @returns {string}
 */
export function triggerBrowserDownload(blob, filename) {
  const { objectUrl } = createDownloadObjectUrl(blob, filename);

  if (typeof document !== 'undefined') {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }

  return objectUrl;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Download aborted');
    err.name = 'AbortError';
    throw err;
  }
}

/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Download aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const t = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(t);
      const err = new Error('Download aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function formatBytesLocal(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export default downloadHls;
