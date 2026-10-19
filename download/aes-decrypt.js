/**
 * AES-128-CBC decryption for HLS segments (same crypto model ffmpeg uses).
 * Uses Web Crypto — no native binaries required.
 */

import { resolveSegmentIv } from '../lib/m3u8-parser.js';

/** @type {Map<string, Promise<CryptoKey>>} */
const keyCache = new Map();

/**
 * @param {string} keyUri
 * @param {typeof fetch} [fetchImpl]
 * @param {AbortSignal} [signal]
 * @returns {Promise<CryptoKey>}
 */
export async function importAes128Key(keyUri, fetchImpl = fetch, signal) {
  if (!keyUri) throw new Error('AES-128 key URI is missing from the playlist');

  let pending = keyCache.get(keyUri);
  if (!pending) {
    pending = (async () => {
      const res = await fetchImpl(keyUri, { signal, credentials: 'include' });
      if (!res.ok) {
        throw new Error(`Failed to fetch AES key (${res.status}): ${keyUri}`);
      }
      const raw = new Uint8Array(await res.arrayBuffer());
      if (raw.byteLength !== 16) {
        throw new Error(
          `AES-128 key must be 16 bytes (got ${raw.byteLength}). Key URI: ${keyUri}`,
        );
      }
      return crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['decrypt']);
    })();
    keyCache.set(keyUri, pending);
    pending.catch(() => keyCache.delete(keyUri));
  }
  return pending;
}

/**
 * Decrypt one HLS segment (or init map) with AES-128-CBC.
 * @param {ArrayBuffer} ciphertext
 * @param {{ method: string, uri?: string, ivHex?: string|null, mediaSequence: number }} keyInfo
 * @param {typeof fetch} [fetchImpl]
 * @param {AbortSignal} [signal]
 * @returns {Promise<ArrayBuffer>}
 */
export async function decryptAes128Segment(ciphertext, keyInfo, fetchImpl = fetch, signal) {
  if (!keyInfo || keyInfo.method !== 'AES-128') {
    return ciphertext;
  }
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto is unavailable — cannot decrypt AES-128 HLS');
  }

  const cryptoKey = await importAes128Key(keyInfo.uri, fetchImpl, signal);
  const iv = resolveSegmentIv(keyInfo.ivHex, keyInfo.mediaSequence);

  try {
    return await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, ciphertext);
  } catch (err) {
    throw new Error(
      `AES-128 decrypt failed for sequence ${keyInfo.mediaSequence}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/**
 * Decrypt an ordered list of segment buffers in parallel (bounded).
 * @param {ArrayBuffer[]} buffers
 * @param {Array<{ key?: { method: string, uri?: string, ivHex?: string|null, mediaSequence: number }|null }>} segments
 * @param {object} [opts]
 * @param {number} [opts.concurrency=6]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {AbortSignal} [opts.signal]
 * @param {(done: number, total: number) => void} [opts.onProgress]
 * @returns {Promise<ArrayBuffer[]>}
 */
export async function decryptSegmentsParallel(buffers, segments, opts = {}) {
  const { concurrency = 6, fetchImpl = fetch, signal, onProgress } = opts;
  const total = buffers.length;
  /** @type {(ArrayBuffer|null)[]} */
  const out = new Array(total).fill(null);
  let next = 0;
  let done = 0;

  async function worker() {
    while (true) {
      if (signal?.aborted) {
        const err = new Error('Download aborted');
        err.name = 'AbortError';
        throw err;
      }
      const i = next++;
      if (i >= total) return;

      const key = segments[i]?.key;
      if (key?.method === 'AES-128') {
        out[i] = await decryptAes128Segment(buffers[i], key, fetchImpl, signal);
      } else if (key?.method && key.method !== 'NONE') {
        throw new Error(
          `Unsupported HLS encryption (${key.method}). Only AES-128 is supported.`,
        );
      } else {
        out[i] = buffers[i];
      }

      done += 1;
      onProgress?.(done, total);
    }
  }

  const needsDecrypt = segments.some((s) => s?.key?.method === 'AES-128');
  if (!needsDecrypt) return buffers;

  const pool = Math.max(1, Math.min(concurrency, total || 1));
  await Promise.all(Array.from({ length: pool }, () => worker()));
  return /** @type {ArrayBuffer[]} */ (out);
}

export function clearKeyCache() {
  keyCache.clear();
}

export default {
  importAes128Key,
  decryptAes128Segment,
  decryptSegmentsParallel,
  clearKeyCache,
};
