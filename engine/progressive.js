/**
 * Direct progressive media download engine (MP4/WebM/MP3/...).
 *
 * Uses only web-standard fetch/Response/Blob APIs. Node 18+ and browsers can
 * both run it; the caller decides how to persist the result.
 */

const MEDIA_MIME = /^(video|audio)\//i;

/**
 * @param {string} [contentType]
 * @returns {boolean}
 */
export function isMediaContentType(contentType = '') {
  const value = String(contentType).toLowerCase();
  return MEDIA_MIME.test(value) || value === 'application/octet-stream';
}

/**
 * @param {string} [contentType]
 * @returns {boolean}
 */
export function isHlsContentType(contentType = '') {
  const value = String(contentType).toLowerCase();
  return (
    value.includes('mpegurl') ||
    value.includes('x-mpegurl') ||
    value.includes('vnd.apple.mpegurl')
  );
}

/**
 * @param {string} url
 * @returns {string}
 */
function extensionFromUrl(url) {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    const match = last.match(/\.([a-z0-9]{2,5})$/i);
    return match ? match[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

/**
 * @param {string} contentType
 * @param {string} url
 * @returns {string}
 */
export function inferMediaExtension(contentType = '', url = '') {
  const type = String(contentType).toLowerCase();

  if (type.startsWith('audio/')) {
    if (type.includes('mp4')) return 'm4a';
    if (type.includes('mpeg')) return 'mp3';
    if (type.includes('aac')) return 'aac';
    if (type.includes('ogg') || type.includes('opus')) return 'opus';
    if (type.includes('flac')) return 'flac';
    if (type.includes('wav')) return 'wav';
    if (type.includes('webm')) return 'webm';
  }

  if (type.includes('mp4')) return 'mp4';
  if (type.includes('webm')) return 'webm';
  if (type.includes('quicktime')) return 'mov';
  if (type.includes('mpeg')) return 'mp3';
  if (type.includes('aac')) return 'aac';
  if (type.includes('ogg') || type.includes('opus')) return 'opus';
  if (type.includes('flac')) return 'flac';
  if (type.includes('wav')) return 'wav';
  const fromUrl = extensionFromUrl(url);
  return fromUrl || 'bin';
}

/**
 * Inspect a direct media URL without downloading the whole body.
 * Tries HEAD, then a 1-byte ranged GET for servers that reject HEAD.
 *
 * @param {string} url
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 * @param {Record<string,string>} [options.headers]
 * @returns {Promise<{url:string,sizeBytes:number,contentType:string,supportsRanges:boolean}>}
 */
export async function probeProgressive(url, options = {}) {
  const { fetchImpl = fetch, signal, headers = {} } = options;
  let res = null;
  let lastError = null;

  try {
    res = await fetchImpl(url, { method: 'HEAD', signal, headers });
  } catch (err) {
    lastError = err;
  }

  if (!res || !res.ok) {
    try {
      res = await fetchImpl(url, {
        method: 'GET',
        signal,
        headers: { ...headers, Range: 'bytes=0-0' },
      });
    } catch (err) {
      lastError = err;
    }
  }

  if (!res || !res.ok) {
    throw lastError || new Error(`HTTP ${res?.status || 'error'} fetching ${url}`);
  }

  const contentType = (res.headers.get('content-type') || '')
    .split(';')[0]
    .trim();
  let sizeBytes = Number(res.headers.get('content-length')) || 0;

  const contentRange = res.headers.get('content-range') || '';
  const rangeTotal = contentRange.match(/\/(\d+)\s*$/);
  if (rangeTotal) sizeBytes = Number(rangeTotal[1]) || sizeBytes;

  const supportsRanges =
    res.status === 206 || res.headers.get('accept-ranges') === 'bytes';

  // A ranged GET body is tiny, but free the connection anyway.
  try {
    await res.body?.cancel?.();
  } catch {
    // ignore
  }

  return { url, sizeBytes, contentType, supportsRanges };
}

/**
 * Start a progressive download and return the response for streaming.
 *
 * @param {string} url
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 * @param {Record<string,string>} [options.headers]
 * @returns {Promise<{url:string,response:Response,sizeBytes:number,contentType:string}>}
 */
export async function openProgressive(url, options = {}) {
  const { fetchImpl = fetch, signal, headers = {} } = options;
  const response = await fetchImpl(url, { signal, headers });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  const sizeBytes = Number(response.headers.get('content-length')) || 0;
  const contentType = (response.headers.get('content-type') || '')
    .split(';')[0]
    .trim();
  return { url, response, sizeBytes, contentType };
}

/**
 * Download a progressive URL into a Blob, reporting byte progress.
 *
 * @param {string} url
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 * @param {Record<string,string>} [options.headers]
 * @param {(p: object) => void} [options.onProgress]
 */
export async function downloadProgressive(url, options = {}) {
  const { fetchImpl = fetch, signal, headers = {}, onProgress } = options;
  const opened = await openProgressive(url, { fetchImpl, signal, headers });
  if (!opened.response.body) {
    throw new Error('Response has no readable body');
  }

  const reader = opened.response.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let loaded = 0;
  const startedAt = Date.now();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    loaded += value.byteLength;
    const elapsed = Math.max(0.001, (Date.now() - startedAt) / 1000);
    onProgress?.({
      phase: 'download',
      loaded,
      total: opened.sizeBytes || undefined,
      percent: opened.sizeBytes ? (loaded / opened.sizeBytes) * 100 : 0,
      speedBps: loaded / elapsed,
      message: opened.sizeBytes
        ? `Downloading… ${loaded}/${opened.sizeBytes} bytes`
        : `Downloading… ${loaded} bytes`,
    });
  }

  return {
    blob: new Blob(chunks, { type: opened.contentType || 'application/octet-stream' }),
    bytes: loaded,
    sizeBytes: opened.sizeBytes,
    contentType: opened.contentType,
    url,
  };
}

/**
 * @param {string} url
 * @param {string} [contentType]
 * @returns {string}
 */
export function suggestProgressiveFilename(url, contentType = '') {
  let base = 'media';
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || 'media';
    base = last.replace(/[^\w.\-]+/g, '_').slice(0, 90) || 'media';
  } catch {
    // keep default
  }
  const ext = inferMediaExtension(contentType, url);
  if (!base.includes('.')) return `${base}.${ext}`;
  return base;
}

export default {
  probeProgressive,
  openProgressive,
  downloadProgressive,
  suggestProgressiveFilename,
  inferMediaExtension,
  isMediaContentType,
  isHlsContentType,
};
