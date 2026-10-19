/**
 * Parallel HLS segment downloader with concurrency limit, retries, and abort.
 * Memory-safe: returns ArrayBuffers kept as separate Blob parts (no giant concat).
 */

/**
 * Sleep that respects AbortSignal.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const t = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(makeAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function makeAbortError() {
  const err = new Error('Download aborted');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw makeAbortError();
}

/**
 * Exponential backoff delay (ms) for attempt index (0-based after first failure).
 * @param {number} attempt
 * @returns {number}
 */
export function backoffMs(attempt) {
  const base = 400 * 2 ** attempt;
  return base + Math.floor(Math.random() * 150);
}

/**
 * Fetch a single segment with Range support and retries.
 * @param {object} options
 * @param {string} options.uri
 * @param {{ offset: number, length: number }|null} [options.byterange]
 * @param {AbortSignal} [options.signal]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.retries]
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchSegment(options) {
  const {
    uri,
    byterange = null,
    signal,
    fetchImpl = fetch,
    retries = 3,
  } = options;

  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    throwIfAborted(signal);

    try {
      /** @type {Record<string, string>} */
      const headers = {};
      if (byterange) {
        const start = byterange.offset;
        const end = byterange.offset + byterange.length - 1;
        headers.Range = `bytes=${start}-${end}`;
      }

      const res = await fetchImpl(uri, { signal, headers });

      if (!res.ok && !(byterange && res.status === 206)) {
        throw new Error(`HTTP ${res.status} for segment: ${uri}`);
      }

      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0) {
        throw new Error(`Empty segment body: ${uri}`);
      }
      return buf;
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      lastError = err;
      if (attempt < retries) {
        await sleep(backoffMs(attempt), signal);
      }
    }
  }

  throw lastError || new Error(`Failed to fetch segment: ${uri}`);
}

/**
 * Download many segments with a concurrency pool.
 * Results are ordered by input index.
 *
 * @param {object} options
 * @param {Array<{ uri: string, byterange?: { offset: number, length: number }|null, index?: number }>} options.segments
 * @param {number} [options.concurrency=6]
 * @param {AbortSignal} [options.signal]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.retries=3]
 * @param {(info: { index: number, loaded: number, completed: number, total: number, bytes: number }) => void} [options.onSegment]
 * @param {(bytes: number) => void} [options.onBytes]
 * @returns {Promise<ArrayBuffer[]>}
 */
export async function fetchSegmentsParallel(options) {
  const {
    segments,
    concurrency = 6,
    signal,
    fetchImpl = fetch,
    retries = 3,
    onSegment,
    onBytes,
  } = options;

  const total = segments.length;
  /** @type {(ArrayBuffer|null)[]} */
  const results = new Array(total).fill(null);
  let completed = 0;
  let nextIndex = 0;

  async function worker() {
    while (true) {
      throwIfAborted(signal);
      const i = nextIndex++;
      if (i >= total) return;

      const job = segments[i];
      const buf = await fetchSegment({
        uri: job.uri,
        byterange: job.byterange || null,
        signal,
        fetchImpl,
        retries,
        index: i,
      });

      results[i] = buf;
      completed += 1;

      if (typeof onBytes === 'function') {
        onBytes(buf.byteLength);
      }
      if (typeof onSegment === 'function') {
        onSegment({
          index: i,
          loaded: buf.byteLength,
          completed,
          total,
          bytes: buf.byteLength,
          duration: Number(job.meta?.duration) || 0,
          meta: job.meta || null,
        });
      }
    }
  }

  const pool = Math.max(1, Math.min(concurrency, total || 1));
  await Promise.all(Array.from({ length: pool }, () => worker()));

  return /** @type {ArrayBuffer[]} */ (results);
}

/**
 * Generic async pool.
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} fn
 * @param {AbortSignal} [signal]
 * @returns {Promise<R[]>}
 */
export async function asyncPool(items, concurrency, fn, signal) {
  const results = new Array(items.length);
  let next = 0;

  async function worker() {
    while (true) {
      throwIfAborted(signal);
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }

  const pool = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: pool }, () => worker()));
  return results;
}

export default fetchSegmentsParallel;
