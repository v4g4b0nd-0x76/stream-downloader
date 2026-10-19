/**
 * HLS / m3u8 download engine (in-browser, no ffmpeg).
 *
 * Formats (zero-deps, portable):
 *   - fMP4/CMAF (.m4s + EXT-X-MAP) → concatenate init+segments → .mp4
 *   - MPEG-TS (.ts)                → concatenate segments → .ts
 *
 * TS→MP4 remux is NOT shipped (would need mux.js / ffmpeg). See muxer.js.
 */

import {
  parseM3u8,
  fetchAndParsePlaylist,
  formatVariantLabel,
} from '../lib/m3u8-parser.js';
import { fetchSegment, fetchSegmentsParallel } from './segment-fetcher.js';
import { buildOutput, suggestFilename } from './muxer.js';
import { createProgressTracker } from './progress.js';

/**
 * @typedef {import('../lib/m3u8-parser.js').ParsedPlaylist} ParsedPlaylist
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
 * Inspect a master or media playlist for the UI.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl=fetch]
 * @param {AbortSignal} [signal]
 */
export async function inspectPlaylist(url, fetchImpl = fetch, signal) {
  const parsed = await fetchAndParsePlaylist(url, fetchImpl, signal);
  const warnings = [];

  if (parsed.encrypted) {
    warnings.push(
      `Encrypted stream (${parsed.encryptionMethod || 'unknown'}) is not supported yet.`
    );
  }
  if (parsed.isLive || (parsed.type === 'media' && !parsed.hasEndlist)) {
    warnings.push(
      'Live playlist (no #EXT-X-ENDLIST): only the current segment snapshot can be downloaded.'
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
 * Download an HLS stream to a Blob.
 *
 * @param {object} options
 * @param {string} [options.masterUrl]
 * @param {string} [options.mediaUrl]
 * @param {string} [options.playlistText]
 * @param {string} [options.selectedVariantUrl]
 * @param {'mp4'|'ts'|'auto'} [options.format='auto']
 * @param {number} [options.concurrency=6]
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

  if (mediaPlaylist.encrypted) {
    const method = mediaPlaylist.encryptionMethod || 'AES';
    throw new Error(
      `Encrypted HLS streams (${method}) are not supported yet. ` +
        'Only clear (unencrypted) playlists can be downloaded.'
    );
  }

  if (!mediaPlaylist.segments.length) {
    throw new Error('Media playlist has no segments to download');
  }

  if (mediaPlaylist.isLive || !mediaPlaylist.hasEndlist) {
    const msg =
      'Live / sliding-window playlist detected (no #EXT-X-ENDLIST). ' +
      'Downloading the currently available segments as a VOD-style snapshot.';
    warnings.push(msg);
    progress.report({ phase: 'inspect', message: msg });
  }

  const segmentFormat = mediaPlaylist.segmentFormat;
  const totalSegments = mediaPlaylist.segments.length;

  progress.setPhase(
    'download',
    `Downloading ${totalSegments} segment${totalSegments === 1 ? '' : 's'}…`
  );
  progress.setTotal(totalSegments);
  progress.setLoaded(0);

  /** @type {ArrayBuffer|null} */
  let initBuf = null;
  const mapInfo = mediaPlaylist.initSegment;

  if (mapInfo?.url) {
    progress.report({ phase: 'download', message: 'Downloading init segment…' });
    initBuf = await fetchSegment({
      uri: mapInfo.url,
      byterange: toFetcherRange(mapInfo.byteRange),
      signal,
      fetchImpl,
      retries: 3,
    });
  }

  const segmentJobs = mediaPlaylist.segments.map((seg, index) => ({
    uri: seg.url,
    byterange: toFetcherRange(seg.byteRange),
    index,
    meta: seg,
  }));

  let completedSegments = 0;
  const segmentBuffers = await fetchSegmentsParallel({
    segments: segmentJobs,
    concurrency,
    signal,
    fetchImpl,
    retries: 3,
    onSegment: () => {
      completedSegments += 1;
      progress.setLoaded(completedSegments);
      progress.report({
        message: `Downloaded ${completedSegments}/${totalSegments} segments`,
      });
    },
    onBytes: (bytes) => {
      progress.observeBytes(bytes);
    },
  });

  let totalBytes = initBuf?.byteLength || 0;
  for (const b of segmentBuffers) totalBytes += b?.byteLength || 0;

  progress.setPhase('mux', 'Assembling file…');

  const assembled = buildOutput({
    segmentFormat,
    preferred: format,
    init: initBuf,
    segments: segmentBuffers,
  });

  if (assembled.warning) warnings.push(assembled.warning);

  const baseUrl =
    mediaPlaylist.url || mediaUrl || selectedVariantUrl || masterUrl || entryUrl || '';
  let filename = preferredName || suggestFilename(baseUrl, assembled.extension);
  if (!filename.toLowerCase().endsWith(`.${assembled.extension}`)) {
    filename = filename.replace(/\.[^.]+$/, '') + `.${assembled.extension}`;
  }

  progress.setPhase('done', `Ready · ${filename}`);
  progress.report({
    phase: 'done',
    loaded: totalSegments,
    total: totalSegments,
    percent: 100,
    message: `Complete (${formatBytesLocal(assembled.bytes || totalBytes)})`,
  });

  /** @type {{ blob: Blob, filename: string, mimeType: string, format: string, bytes: number, warnings: string[], savedViaFilePicker?: boolean }} */
  const result = {
    blob: assembled.blob,
    filename,
    mimeType: assembled.mimeType,
    format: assembled.format,
    bytes: assembled.bytes,
    warnings,
  };

  if (useFilePicker) {
    const saved = await trySaveWithFilePicker(
      assembled.blob,
      filename,
      assembled.mimeType,
      signal
    );
    if (saved) result.savedViaFilePicker = true;
  }

  return result;
}

/**
 * @param {ParsedPlaylist} master
 * @param {object} opts
 */
async function resolveMediaPlaylist(master, opts) {
  const { selectedVariantUrl, fetchImpl, signal, progress } = opts;

  if (!master.variants.length) {
    throw new Error('Master playlist has no variants');
  }

  let variantUrl = selectedVariantUrl;
  if (!variantUrl) {
    variantUrl = master.variants[0].url;
    progress?.report({
      phase: 'inspect',
      message: `Auto-selected variant: ${master.variants[0].label || formatVariantLabel(master.variants[0])}`,
    });
  }

  progress?.setPhase('inspect', 'Fetching media playlist…');
  return fetchAndParsePlaylist(variantUrl, fetchImpl, signal);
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

function formatBytesLocal(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export default downloadHls;
