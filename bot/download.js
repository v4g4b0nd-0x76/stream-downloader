/**
 * Bot-side download orchestration. Reuses the CLI queue runner so direct
 * HLS/progressive media and the yt-dlp/spotDL native bridge behave the same.
 */

import fs from 'node:fs';
import path from 'node:path';

import { inspectSource, pickQuality } from '../engine/source.js';
import { createNodeNativeBridge } from '../engine/native-node.js';
import { createQueueJobRunner, safeNativeCheck } from '../cli/jobs.js';

const VIDEO_EXT = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv']);
const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac']);

const MIME = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  ts: 'video/mp2t',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
};

/**
 * @param {string} filename
 * @returns {{ kind: 'video'|'audio'|'document', mime: string }}
 */
export function mediaMeta(filename) {
  const ext = path.extname(String(filename || '')).slice(1).toLowerCase();
  if (VIDEO_EXT.has(ext)) return { kind: 'video', mime: MIME[ext] };
  if (AUDIO_EXT.has(ext)) return { kind: 'audio', mime: MIME[ext] };
  return { kind: 'document', mime: MIME[ext] || 'application/octet-stream' };
}

/**
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function listFiles(dir) {
  const files = [];
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(full)));
    else files.push(full);
  }
  return files.sort();
}

/**
 * @param {object} options
 * @param {object} options.config
 * @param {typeof fetch} [options.fetchImpl]
 * @param {Record<string,string>} [options.headers]
 * @param {object} [options.native]
 */
export function createDownloader({
  config,
  fetchImpl = fetch,
  headers = {},
  native = createNodeNativeBridge(),
}) {
  let nativeInfo = null;

  /**
   * @param {object} job
   * @param {string} job.url
   * @param {string} [job.quality]
   * @param {string} [job.format]
   * @param {AbortSignal} [job.signal]
   * @param {(p: object) => void} [job.onProgress]
   * @param {(source: object) => void} [job.onSource]
   */
  return async function download({
    url,
    quality,
    format,
    strictQuality = false,
    strictFormat = false,
    signal,
    onProgress,
    onSource,
  }) {
    const source = await inspectSource(url, { fetchImpl, headers, signal });
    onSource?.(source);

    const wantedQuality =
      quality && !/^(best|auto)$/i.test(quality) ? quality : '';
    let chosenQuality = source.qualities?.[0] || null;
    if (wantedQuality) {
      chosenQuality = pickQuality(source, wantedQuality);
      if (!chosenQuality) {
        const available = (source.qualities || [])
          .map((item) => item.label || item.id)
          .join(', ');
        if (strictQuality) {
          throw new Error(
            `Quality ${wantedQuality} is not available for this link. Available: ${
              available || 'source only'
            }`,
          );
        }
        chosenQuality = source.qualities?.[0] || null;
      }
    }

    const wantedFormat = format && format !== 'auto' ? format : '';
    let chosenFormat = source.formats?.[0] || '';
    if (wantedFormat) {
      if ((source.formats || []).includes(wantedFormat)) {
        chosenFormat = wantedFormat;
      } else if (strictFormat) {
        throw new Error(
          `Format ${wantedFormat} is not available for this link. Available: ${
            (source.formats || []).join(', ') || 'source only'
          }`,
        );
      }
    }

    await fs.promises.mkdir(config.dataDir, { recursive: true });
    const outDir = await fs.promises.mkdtemp(
      path.join(config.dataDir, 'job-'),
    );

    nativeInfo = nativeInfo || (await safeNativeCheck(native));
    const opts = {
      format: chosenFormat,
      quality: '',
      bitrate: '',
      cookies: '',
      userAuth: false,
      concurrency: 6,
      retries: 3,
      proxy: '',
      cookiesFromBrowser: '',
      playerClient: '',
      playlist: false,
    };
    const runJob = createQueueJobRunner({
      opts,
      native,
      fetchImpl,
      headers,
      nativeInfo,
    });

    const entry = {
      url: source.pageUrl || url,
      outDir,
      index: 0,
      format: chosenFormat,
      // Labels survive a page re-resolution (fresh signed URL, same tier).
      qualityId: chosenQuality?.label || chosenQuality?.id || '',
      bitrate: '',
    };

    await runJob(entry, {
      signal,
      onProgress: onProgress || (() => {}),
    });

    const files = [];
    for (const file of await listFiles(outDir)) {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile() || stat.size === 0) continue;
      files.push({
        path: file,
        filename: path.basename(file),
        bytes: stat.size,
        ...mediaMeta(file),
      });
    }
    if (!files.length) {
      throw new Error('The download finished without producing a file');
    }

    return { source, outDir, files, quality: chosenQuality, format: chosenFormat };
  };
}

/**
 * Lightweight link inspector used by the bot to offer quality/format choices
 * before downloading.
 *
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {Record<string,string>} [options.headers]
 */
export function createInspector({ fetchImpl = fetch, headers = {} } = {}) {
  return (url, signal) => inspectSource(url, { fetchImpl, headers, signal });
}

/**
 * @param {string} dir
 */
export async function removeJobDir(dir) {
  if (!dir) return;
  await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
}

export default createDownloader;