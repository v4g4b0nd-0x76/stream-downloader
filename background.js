/**
 * Background service worker — smart media detection, settings, proxy, downloads.
 */

import { browser } from './lib/browser.js';
import { MSG } from './lib/messages.js';
import { parsePlaylist } from './lib/m3u8-parser.js';
import { downloadHls, inspectPlaylist } from './engine/hls.js';
import { inspectSource } from './engine/source.js';
import { searchSources } from './engine/search.js';
import { resolveAudioContainer } from './download/muxer.js';
import { saveBlobForDownload } from './lib/save-download.js';
import {
  loadSettings,
  saveSettings,
  applyFilenameTemplate,
} from './lib/settings.js';
import { applyProxySettings, formatProxyUrl } from './lib/proxy.js';
import {
  classifyMediaRequest,
  isSpotifyMediaHost,
  looksLikeHlsBody,
  detectionRank,
  cleanMediaUrl,
  extractYoutubeVideoId,
  cleanYoutubeWatchUrl,
  createYoutubeVariants,
} from './lib/smart-detect.js';
import {
  mergeHlsStreamList,
  consolidateHlsStreams,
} from './lib/stream-groups.js';
import { spotifyLabel, createSpotifyFormats } from './lib/spotify.js';
import {
  HISTORY_KEY,
  HISTORY_CAP,
  JobStatus,
  createQueueJob,
  appendTrace,
  statusFromPhase,
  appendHistory,
  clearCompletedJobs,
  cancelJob,
  nextQueuedJob,
  hasRunningJob,
  countRunningJobs,
  serializeQueue,
  isTerminalStatus,
} from './lib/download-queue.js';

/**
 * @typedef {{
 *   url: string,
 *   tabId: number,
 *   detectedAt: number,
 *   contentType?: string,
 *   contentLength?: number,
 *   kind: string,
 *   label?: string,
 *   confidence?: number,
 *   reason?: string,
 *   downloadable?: boolean,
 *   source?: string,
 *   parsed?: object,
 *   title?: string,
 *   availableFormats?: string[],
 * }} DetectedStream
 */

const MANUAL_TAB = 'manual';
const memoryStreams = new Map();
const watchingTabs = new Set();
let watchingEnabled = true;
const detecting = new Set();
/** @type {Map<string, AbortController>} */
const activeAborts = new Map();
/** @type {ReturnType<typeof createQueueJob>[]} */
let downloadQueue = [];
/** @type {import('./lib/settings.js').Settings|null} */
let cachedSettings = null;
let pumpRunning = false;

const STORAGE_KEY = 'detectedStreams';

async function getSettingsCached() {
  if (!cachedSettings) cachedSettings = await loadSettings();
  return cachedSettings;
}

async function loadAllStreams() {
  try {
    if (browser.storage?.session) {
      const data = await browser.storage.session.get(STORAGE_KEY);
      return data[STORAGE_KEY] || {};
    }
  } catch {
    // fall through
  }
  const out = {};
  for (const [tabId, streams] of memoryStreams) {
    out[String(tabId)] = streams;
  }
  return out;
}

async function saveAllStreams(all) {
  try {
    if (browser.storage?.session) {
      await browser.storage.session.set({ [STORAGE_KEY]: all });
      return;
    }
  } catch {
    // fall through
  }
  memoryStreams.clear();
  for (const [tabId, streams] of Object.entries(all)) {
    memoryStreams.set(String(tabId), streams);
  }
}

function visibleStreams(list) {
  return consolidateHlsStreams(
    (list || []).filter((s) => !(s.kind === 'hls' && isSpotifyMediaHost(s.url))),
  ).sort((a, b) => detectionRank(b) - detectionRank(a));
}

async function getStreamsForTab(tabId) {
  const all = await loadAllStreams();
  const list = [
    ...(all[MANUAL_TAB] || []),
    ...(all[String(tabId)] || []),
  ];
  return visibleStreams(list);
}

function notifyStreamsUpdated(tabId) {
  browser.runtime
    .sendMessage({ type: MSG.STREAMS_UPDATED, tabId })
    .catch(() => {});
}

async function enrichSpotifyStream(tabId, spotifyType, spotifyId, canonicalUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const endpoint = `https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalUrl)}`;
    const res = await fetch(endpoint, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.title && !data?.thumbnail_url) return;
    const patch = {
      url: canonicalUrl,
      pageUrl: canonicalUrl,
      tabId,
      detectedAt: Date.now(),
      kind: 'spotify',
      spotifyType,
      spotifyId,
      source: 'dom',
    };
    if (data.title) patch.title = String(data.title);
    if (data.thumbnail_url) patch.coverUrl = String(data.thumbnail_url);
    const all = await loadAllStreams();
    const stillPresent = (all[String(tabId)] || []).some(
      (s) =>
        s.kind === 'spotify' &&
        s.spotifyId === spotifyId &&
        s.spotifyType === spotifyType,
    );
    if (!stillPresent) return;
    await addStream(tabId, patch);
  } catch {
    // oEmbed is best-effort; private items may reject it.
  } finally {
    clearTimeout(timer);
  }
}

async function addStream(tabId, stream) {
  const all = await loadAllStreams();
  const key = String(tabId);
  const list = all[key] ? [...all[key]] : [];

  if (stream.kind === 'spotify' || stream.spotifyId) {
    if (stream.nowPlaying) {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const existing = list[i];
        if (
          existing.kind === 'spotify' &&
          existing.nowPlaying &&
          existing.spotifyId !== stream.spotifyId
        ) {
          list.splice(i, 1);
        }
      }
    }

    const idx = list.findIndex(
      (s) =>
        s.kind === 'spotify' &&
        ((stream.spotifyId &&
          s.spotifyId === stream.spotifyId &&
          s.spotifyType === stream.spotifyType) ||
          s.url === stream.url),
    );

    if (idx >= 0) {
      const prev = list[idx];
      const next = { ...prev, ...stream, detectedAt: prev.detectedAt };
      next.kind = 'spotify';
      next.label = `Spotify ${spotifyLabel(next.spotifyType || 'track')}`;
      next.downloadable = true;
      next.availableFormats = createSpotifyFormats();
      const same =
        prev.kind === next.kind &&
        prev.title === next.title &&
        (prev.coverUrl || '') === (next.coverUrl || '') &&
        (prev.description || '') === (next.description || '') &&
        prev.spotifyType === next.spotifyType &&
        prev.spotifyId === next.spotifyId &&
        !!prev.nowPlaying === !!next.nowPlaying;
      if (same) return;
      list[idx] = next;
    } else {
      stream.kind = 'spotify';
      stream.label = `Spotify ${spotifyLabel(stream.spotifyType || 'track')}`;
      stream.downloadable = true;
      stream.availableFormats = createSpotifyFormats();
      list.push(stream);
    }

    all[key] = list;
    await saveAllStreams(all);
    notifyStreamsUpdated(tabId);
    return;
  }

  if (stream.kind === 'hls') {
    const merged = mergeHlsStreamList(list, { ...stream, tabId });
    if (!merged.changed) return;
    all[key] = merged.list;
    await saveAllStreams(all);
    notifyStreamsUpdated(tabId);
    return;
  }

  // Consolidate YouTube videos by videoId; playlists by playlistId.
  const isPlaylist = stream.kind === 'youtube-playlist' || !!stream.playlistId;
  const isYt = !isPlaylist && (stream.kind === 'youtube' || !!stream.videoId);
  const idx = list.findIndex((s) => {
    if (isPlaylist) {
      return (
        s.kind === 'youtube-playlist' &&
        ((stream.playlistId && s.playlistId === stream.playlistId) || s.url === stream.url)
      );
    }
    if (s.kind === 'youtube-playlist' || s.kind === 'spotify') return false;
    if (stream.videoId && s.videoId && s.videoId === stream.videoId) return true;
    if (isYt && s.kind === 'youtube') {
      if (stream.pageUrl && s.pageUrl && stream.pageUrl === s.pageUrl) return true;
      if (s.url === stream.url) return true;
      if (stream.url && (stream.url.includes('googlevideo.com') || stream.url.includes('youtube.com'))) return true;
    }
    return s.url === stream.url;
  });

  let changed = false;
  if (idx >= 0) {
    const prev = list[idx];
    const title = stream.title || prev.title;
    const parsed = stream.parsed || prev.parsed;
    const variants =
      stream.variants ||
      prev.variants ||
      parsed?.variants ||
      (isYt || isPlaylist ? createYoutubeVariants(false) : undefined);
    const pageUrl = stream.pageUrl || prev.pageUrl;
    const primaryUrl = (prev.url && prev.url.includes('youtube.com'))
      ? prev.url
      : ((stream.url && stream.url.includes('youtube.com')) ? stream.url : (pageUrl || prev.url));
    const next = {
      ...prev,
      ...stream,
      url: primaryUrl,
      title,
      variants,
      parsed,
      pageUrl,
      detectedAt: prev.detectedAt,
    };
    if (isPlaylist) {
      next.kind = 'youtube-playlist';
      next.label = 'YouTube Playlist';
      next.downloadable = true;
      next.availableFormats = ['mp4', 'mp3'];
      next.playlistId = stream.playlistId || prev.playlistId;
      next.playlistTitle = stream.playlistTitle || prev.playlistTitle || title;
      if (stream.itemCount != null) next.itemCount = stream.itemCount;
    } else if (isYt) {
      next.kind = 'youtube';
      next.label = 'YouTube';
      next.downloadable = true;
      next.availableFormats = ['mp4', 'mp3'];
    }

    // Skip write/notify if nothing meaningful changed (stops popup flicker)
    const same =
      prev.kind === next.kind &&
      prev.label === next.label &&
      prev.title === next.title &&
      prev.downloadable === next.downloadable &&
      prev.contentType === next.contentType &&
      (prev.variants?.length || 0) === (next.variants?.length || 0) &&
      prev.parsed?.type === next.parsed?.type &&
      prev.parsed?.encrypted === next.parsed?.encrypted &&
      (prev.parsed?.variants?.length || 0) === (next.parsed?.variants?.length || 0) &&
      (prev.parsed?.segments?.length || 0) === (next.parsed?.segments?.length || 0) &&
      (prev.playlistId || '') === (next.playlistId || '') &&
      (prev.itemCount || 0) === (next.itemCount || 0) &&
      JSON.stringify(prev.chapters || []) === JSON.stringify(next.chapters || []);

    if (same) return;
    list[idx] = next;
    changed = true;
  } else {
    if (isPlaylist) {
      stream.kind = 'youtube-playlist';
      stream.label = 'YouTube Playlist';
      stream.downloadable = true;
      stream.availableFormats = ['mp4', 'mp3'];
      if (!stream.variants) {
        stream.variants = createYoutubeVariants(false);
      }
      if (stream.pageUrl && !stream.url.includes('youtube.com')) {
        stream.url = stream.pageUrl;
      }
    } else if (isYt) {
      stream.kind = 'youtube';
      stream.label = 'YouTube';
      stream.downloadable = true;
      stream.availableFormats = ['mp4', 'mp3'];
      if (!stream.variants) {
        stream.variants = createYoutubeVariants(false);
      }
      if (stream.pageUrl && !stream.url.includes('youtube.com')) {
        stream.url = stream.pageUrl;
      }
    } else if (stream.parsed?.variants?.length && !stream.variants) {
      stream.variants = stream.parsed.variants;
    }
    list.push(stream);
    changed = true;
  }
  if (!changed) return;
  all[key] = list;
  await saveAllStreams(all);
  notifyStreamsUpdated(tabId);
}

async function clearStreamsForTab(tabId) {
  const all = await loadAllStreams();
  delete all[String(tabId)];
  await saveAllStreams(all);
}

function shouldWatchTab(tabId) {
  if (!watchingEnabled) return false;
  if (tabId == null || tabId < 0) return false;
  if (watchingTabs.size === 0) return true;
  return watchingTabs.has(tabId);
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  const hit = headers.find((h) => h.name.toLowerCase() === name.toLowerCase());
  return hit?.value;
}

function contentLengthFromHeaders(headers) {
  const raw = headerValue(headers, 'content-length');
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

/** Throttle queue broadcasts during rapid segment progress. */
let queueBroadcastTimer = null;
let pendingQueueJob = null;

function broadcastProgress(progress) {
  const targetId = progress?.jobId || activeAborts.keys().next().value;
  if (targetId && progress) {
    const job = downloadQueue.find((j) => j.id === targetId);
    if (job && !isTerminalStatus(job.status)) {
      const message = progress.message || job.message || '';
      const speedBps = Number.isFinite(progress.speedBps)
        ? progress.speedBps
        : job.speedBps || 0;
      // Prefer real byte totals from the tracker — NOT segment counts in `loaded`
      const bytes = Number.isFinite(progress.bytesLoaded)
        ? progress.bytesLoaded
        : Number.isFinite(progress.bytes)
          ? progress.bytes
          : job.bytes;
      const patch = {
        percent: Number.isFinite(progress.percent) ? progress.percent : job.percent,
        message,
        bytes,
        speedBps,
        mediaSeconds: Number.isFinite(progress.mediaSeconds)
          ? progress.mediaSeconds
          : job.mediaSeconds || 0,
        mediaDuration: Number.isFinite(progress.mediaDuration)
          ? progress.mediaDuration
          : job.mediaDuration || 0,
        mediaTime: progress.mediaTime || job.mediaTime || '',
        mediaTimeTotal: progress.mediaTimeTotal || job.mediaTimeTotal || '',
        itemIndex: Number.isFinite(progress.itemIndex)
          ? progress.itemIndex
          : job.itemIndex || 0,
        itemCount: Number.isFinite(progress.itemCount)
          ? progress.itemCount
          : job.itemCount || 0,
        trace: appendTrace(job.trace, message),
      };
      if (progress.phase && progress.phase !== 'done' && progress.phase !== 'error') {
        patch.status = statusFromPhase(progress.phase);
      }
      updateJob(targetId, patch, { throttle: true });
    }
  }
  browser.runtime
    .sendMessage({ type: MSG.DOWNLOAD_PROGRESS, jobId: targetId, ...progress })
    .catch(() => {});
}

function broadcastQueue(changedJob = null) {
  const snapshot = serializeQueue(downloadQueue);
  const jobSnap = changedJob
    ? snapshot.find((j) => j.id === changedJob.id) || serializeQueue([changedJob])[0]
    : null;
  browser.runtime
    .sendMessage({
      type: MSG.QUEUE_UPDATED,
      queue: snapshot,
      job: jobSnap,
    })
    .catch(() => {});
}

function flushQueueBroadcast() {
  queueBroadcastTimer = null;
  if (pendingQueueJob) {
    const job = pendingQueueJob;
    pendingQueueJob = null;
    broadcastQueue(job);
  }
}

/**
 * @param {string} id
 * @param {object} patch
 * @param {{ throttle?: boolean }} [opts]
 */
function updateJob(id, patch, opts = {}) {
  const idx = downloadQueue.findIndex((j) => j.id === id);
  if (idx < 0) return null;
  const prev = downloadQueue[idx];
  let next = { ...prev, ...patch };
  if (patch.message && !patch.trace) {
    next.trace = appendTrace(prev.trace, patch.message);
  }
  downloadQueue[idx] = next;

  if (opts.throttle) {
    pendingQueueJob = next;
    if (!queueBroadcastTimer) {
      queueBroadcastTimer = setTimeout(flushQueueBroadcast, 200);
    }
    return next;
  }

  if (queueBroadcastTimer) {
    clearTimeout(queueBroadcastTimer);
    queueBroadcastTimer = null;
    pendingQueueJob = null;
  }
  broadcastQueue(next);
  return next;
}

async function loadHistory() {
  try {
    if (!browser.storage?.local) return [];
    const data = await browser.storage.local.get(HISTORY_KEY);
    return Array.isArray(data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
  } catch {
    return [];
  }
}

async function saveHistory(list) {
  if (!browser.storage?.local) return;
  await browser.storage.local.set({ [HISTORY_KEY]: list });
}

async function recordHistory(job) {
  const history = await loadHistory();
  const next = appendHistory(history, job, HISTORY_CAP);
  await saveHistory(next);
  return next;
}

/**
 * @param {object} opts
 */
function enqueueDownloadJob(opts) {
  const job = createQueueJob({
    url: opts.url,
    pageUrl: opts.pageUrl || '',
    filename: opts.filename || '',
    format: opts.format || 'auto',
    kind: opts.kind || 'hls',
    selectedVariantUrl: opts.selectedVariantUrl,
    title: opts.title || '',
    spotifyType: opts.spotifyType || '',
    spotifyId: opts.spotifyId || '',
    coverUrl: opts.coverUrl || '',
    description: opts.description || '',
    trackCount: opts.trackCount,
    chapterTitle: opts.chapterTitle || '',
    sectionStart: opts.sectionStart,
    sectionEnd: opts.sectionEnd,
    chapterIndex: opts.chapterIndex,
    status: JobStatus.QUEUED,
    message: 'Queued — waiting to start full download…',
    trace: ['Queued — waiting to start full download…'],
  });
  downloadQueue.push(job);
  broadcastQueue();
  pumpQueue().catch((err) => {
    console.warn('[queue] pump error', err);
  });
  return job;
}

let ytdlpCache = null;

async function checkYtDlpAvailable() {
  if (ytdlpCache && Date.now() - ytdlpCache.timestamp < 30000 && ytdlpCache.data?.available) {
    return ytdlpCache.data;
  }
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime?.sendNativeMessage) {
    return { ok: false, available: false, error: 'Native messaging not supported', extensionId: api?.runtime?.id };
  }
  try {
    let res;
    // Support Firefox Promise-based sendNativeMessage
    if (globalThis.browser?.runtime?.sendNativeMessage) {
      try {
        res = await globalThis.browser.runtime.sendNativeMessage('com.stream_save.ytdlp', { action: 'check' });
      } catch (err) {
        return {
          ok: false,
          available: false,
          error: err?.message || String(err),
          extensionId: api.runtime?.id,
        };
      }
    } else {
      res = await new Promise((resolve) => {
        try {
          api.runtime.sendNativeMessage(
            'com.stream_save.ytdlp',
            { action: 'check' },
            (response) => {
              const err = api.runtime.lastError;
              if (err || !response) {
                resolve({
                  ok: false,
                  available: false,
                  error: err?.message || 'Host not connected',
                  extensionId: api.runtime?.id,
                });
              } else {
                resolve(response);
              }
            },
          );
        } catch (e) {
          resolve({ ok: false, available: false, error: String(e), extensionId: api.runtime?.id });
        }
      });
    }

    if (res && res.available) {
      ytdlpCache = { timestamp: Date.now(), data: res };
    }
    return res;
  } catch (e) {
    return { ok: false, available: false, error: String(e), extensionId: api.runtime?.id };
  }
}

/**
 * One-shot native request (metadata/search) over a native messaging port.
 *
 * @param {object} message
 * @param {number} [timeoutMs]
 * @returns {Promise<object>}
 */
function nativeRequest(message, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const api = globalThis.browser ?? globalThis.chrome;
    if (!api?.runtime?.connectNative) {
      reject(new Error('Native messaging is not supported'));
      return;
    }
    let port;
    try {
      port = api.runtime.connectNative('com.stream_save.ytdlp');
    } catch (err) {
      reject(err);
      return;
    }
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        port.disconnect();
      } catch {
        // ignore
      }
      fn(value);
    };
    timer = setTimeout(
      () => finish(reject, new Error('Native host timed out')),
      timeoutMs,
    );
    port.onMessage.addListener((msg) => {
      if (settled) return;
      if (msg.type === 'error') {
        finish(reject, new Error(msg.error || 'Native host error'));
        return;
      }
      if (msg.type === 'metadata' || msg.type === 'search') {
        finish(resolve, msg);
      }
    });
    port.onDisconnect.addListener((p) => {
      if (settled) return;
      const err = (p || port)?.error || api.runtime?.lastError;
      finish(
        reject,
        new Error(err?.message || 'Native host disconnected'),
      );
    });
    try {
      port.postMessage(message);
    } catch (err) {
      finish(reject, err);
    }
  });
}

/**
 * Adapter passed to inspectSource()/searchSources() so the popup sees real
 * titles, thumbnails, and format lists when the bridge is connected.
 */
function nativeInspectorAdapter(settings) {
  if (settings?.useYtDlp === false) return null;
  const proxy = formatProxyUrl(settings?.proxy) || '';
  return {
    metadata: (payload, opts = {}) =>
      nativeRequest(
        { action: 'metadata', ...payload, proxy },
        opts.timeoutMs || 45000,
      ),
    search: (payload, opts = {}) =>
      nativeRequest(
        { action: 'search', ...payload, proxy },
        opts.timeoutMs || 180000,
      ),
  };
}

function downloadViaYtDlp({ job, url, format, quality, settings, signal }) {
  return new Promise((resolve, reject) => {
    const api = globalThis.browser ?? globalThis.chrome;
    if (!api?.runtime?.connectNative) {
      reject(new Error('connectNative unavailable in this browser'));
      return;
    }

    let port;
    try {
      port = api.runtime.connectNative('com.stream_save.ytdlp');
    } catch (e) {
      reject(e);
      return;
    }

    let finished = false;

    if (signal) {
      signal.addEventListener('abort', () => {
        if (finished) return;
        finished = true;
        try {
          port.postMessage({ action: 'cancel', jobId: job.id });
          port.disconnect();
        } catch {
          // ignore
        }
        reject(new Error('Download cancelled'));
      });
    }

    port.onMessage.addListener((msg) => {
      if (finished) return;
      if (msg.type === 'progress') {
        broadcastProgress({
          jobId: job.id,
          percent: msg.percent,
          message: msg.message,
          phase: msg.phase || 'downloading',
          itemIndex: msg.itemIndex,
          itemCount: msg.itemCount,
        });
      } else if (msg.type === 'done') {
        finished = true;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        const filenames = Array.isArray(msg.filenames) ? msg.filenames.filter(Boolean) : [];
        resolve({
          filename: msg.filename || filenames[0] || (format === 'mp3' ? 'audio.mp3' : 'video.mp4'),
          filenames,
          fileCount: Number(msg.count) || filenames.length || 1,
          format: format || 'mp4',
          bytes: 0,
          savedViaNative: true,
          path: msg.path,
        });
      } else if (msg.type === 'error') {
        finished = true;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        reject(new Error(msg.error || 'yt-dlp download failed'));
      }
    });

    port.onDisconnect.addListener((p) => {
      if (finished) return;
      const portObj = p || port;
      const err = portObj?.error || api.runtime?.lastError;
      const errMsg = err?.message || (typeof err === 'string' ? err : 'yt-dlp host disconnected');
      reject(new Error(errMsg));
    });

    const proxyUrl = formatProxyUrl(settings.proxy);

    const isPlaylistJob = job.kind === 'youtube-playlist';
    const isYtJob =
      job.kind === 'youtube' || job.kind === 'youtube-playlist';
    const targetUrl = isPlaylistJob
      ? (job.playlistUrl || job.pageUrl || url)
      : isYtJob
        ? cleanYoutubeWatchUrl(job.pageUrl || url, false)
        : (job.pageUrl || url);

    port.postMessage({
      action: 'download',
      jobId: job.id,
      url: targetUrl,
      format,
      quality: isYtJob
        ? quality || job.selectedVariantUrl || undefined
        : undefined,
      formatId: isYtJob ? undefined : job.selectedVariantUrl || undefined,
      proxy: proxyUrl,
      downloadPlaylist: isPlaylistJob,
      playlist: isPlaylistJob,
      playlistId: job.playlistId || '',
      title: job.title || '',
      chapterTitle: job.chapterTitle || '',
      sectionStart: job.sectionStart,
      sectionEnd: job.sectionEnd,
      chapterIndex: job.chapterIndex,
    });
  });
}

function downloadViaSpotDl({ job, settings, signal }) {
  return new Promise((resolve, reject) => {
    const api = globalThis.browser ?? globalThis.chrome;
    if (!api?.runtime?.connectNative) {
      reject(new Error('connectNative unavailable in this browser'));
      return;
    }

    let port;
    try {
      port = api.runtime.connectNative('com.stream_save.ytdlp');
    } catch (e) {
      reject(e);
      return;
    }

    let finished = false;

    if (signal) {
      signal.addEventListener('abort', () => {
        if (finished) return;
        finished = true;
        try {
          port.postMessage({ action: 'cancel', jobId: job.id });
          port.disconnect();
        } catch {
          // ignore
        }
        reject(new Error('Download cancelled'));
      });
    }

    port.onMessage.addListener((msg) => {
      if (finished) return;
      if (msg.type === 'progress') {
        broadcastProgress({
          jobId: job.id,
          percent: msg.percent,
          message: msg.message,
          phase: msg.phase || 'downloading',
          itemIndex: msg.itemIndex,
          itemCount: msg.itemCount,
        });
      } else if (msg.type === 'done') {
        finished = true;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        const filenames = Array.isArray(msg.filenames) ? msg.filenames.filter(Boolean) : [];
        resolve({
          filename: msg.filename || 'spotify',
          filenames,
          fileCount: Number(msg.count) || filenames.length || 1,
          format: job.format || 'mp3',
          bytes: 0,
          savedViaNative: true,
          path: msg.path,
        });
      } else if (msg.type === 'error') {
        finished = true;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        reject(new Error(msg.error || 'spotDL download failed'));
      }
    });

    port.onDisconnect.addListener((p) => {
      if (finished) return;
      const portObj = p || port;
      const err = portObj?.error || api.runtime?.lastError;
      reject(new Error(err?.message || 'spotDL host disconnected'));
    });

    const proxyUrl = formatProxyUrl(settings.proxy);

    port.postMessage({
      action: 'spotify_download',
      jobId: job.id,
      url: job.url,
      format: job.format || 'mp3',
      bitrate: job.selectedVariantUrl || '128k',
      trackCount: job.trackCount || undefined,
      threads: settings.concurrency || 4,
      proxy: proxyUrl,
      cookieFile: settings.spotifyCookieFile || '',
      userAuth: !!settings.spotifyUserAuth,
    });
  });
}

async function runJob(job) {
  const settings = await getSettingsCached();
  const abortCtrl = new AbortController();
  activeAborts.set(job.id, abortCtrl);
  const { signal } = abortCtrl;

  updateJob(job.id, {
    status: JobStatus.DOWNLOADING,
    startedAt: Date.now(),
    percent: 0,
    message: 'Starting download…',
    error: null,
  });

  try {
    broadcastProgress({
      phase: 'inspect',
      percent: 0,
      message: 'Starting download…',
      jobId: job.id,
    });

    const streamKind = job.kind || 'hls';
    let result;

    if (streamKind === 'spotify') {
      const info = await checkYtDlpAvailable();
      if (!info?.ok) {
        throw new Error(
          info?.error ||
            'Native host is not connected. Run ./scripts/install-host.sh, then reconnect in Settings.',
        );
      }
      if (!info.spotdl) {
        throw new Error(
          'spotDL is required for Spotify downloads. Install it with "pipx install spotdl", then reconnect the native host in Settings.',
        );
      }
      result = await downloadViaSpotDl({ job, settings, signal });
    } else if (streamKind === 'youtube' || streamKind === 'youtube-playlist') {
      const isPlaylistJob = streamKind === 'youtube-playlist';
      const ytdlpInfo = settings.useYtDlp !== false ? await checkYtDlpAvailable() : { available: false };
      if (ytdlpInfo.available) {
        result = await downloadViaYtDlp({
          job,
          url: job.pageUrl || job.url,
          format: job.format,
          quality: job.selectedVariantUrl,
          settings,
          signal,
        });
      } else {
        const detail = ytdlpInfo?.error ? ` (${ytdlpInfo.error})` : '';
        const extId = ytdlpInfo?.extensionId ? ` [Extension ID: ${ytdlpInfo.extensionId}]` : '';
        if (isPlaylistJob) {
          throw new Error(`yt-dlp native host is required to download YouTube playlists${detail}${extId}. Please ensure the native host is connected in Options.`);
        }
        const targetUrl = job.pageUrl || job.url;
        if (targetUrl.includes('youtube.com/watch') || targetUrl.includes('youtube.com/shorts') || targetUrl.includes('youtu.be/')) {
          throw new Error(`yt-dlp native host is required to download YouTube streams${detail}${extId}. Please ensure the native host is connected in Options.`);
        }
        result = await downloadProgressive(job.url, settings, signal, {
          jobId: job.id,
          format: job.format,
          title: job.title,
        });
      }
    } else if (streamKind === 'platform' || streamKind === 'generic') {
      const ytdlpInfo =
        settings.useYtDlp !== false
          ? await checkYtDlpAvailable()
          : { available: false };
      if (!ytdlpInfo.available) {
        const detail = ytdlpInfo?.error ? ` (${ytdlpInfo.error})` : '';
        throw new Error(
          `yt-dlp native host is required for this link${detail}. ` +
            'Install yt-dlp/ffmpeg and reconnect the host in Settings.',
        );
      }
      result = await downloadViaYtDlp({
        job,
        url: job.pageUrl || job.url,
        format: job.format,
        quality: '',
        settings,
        signal,
      });
    } else if (streamKind === 'progressive' || streamKind === 'audio') {
      result = await downloadProgressive(job.url, settings, signal, {
        jobId: job.id,
        format: job.format,
        title: job.title,
      });
    } else if (streamKind === 'dash') {
      throw new Error('DASH (.mpd) download is not supported yet — use HLS when available');
    } else {
      let ext = 'mp4';
      if (job.format === 'ts') ext = 'ts';
      else if (job.format === 'mp3') ext = 'mp3';
      else if (job.format === 'm4a') ext = 'm4a';

      const fetchWithReferer = (input, init = {}) => {
        const headers = new Headers(init.headers || {});
        if (job.pageUrl && !headers.has('Referer')) {
          headers.set('Referer', job.pageUrl);
        }
        return fetch(input, { ...init, headers });
      };

      result = await downloadHls({
        masterUrl: job.url,
        mediaUrl: job.url,
        selectedVariantUrl: job.selectedVariantUrl || undefined,
        format: job.format || settings.defaultFormat || 'auto',
        filename:
          job.filename ||
          applyFilenameTemplate(settings.filenameTemplate, {
            title: job.title || 'video',
            url: job.url,
            ext,
          }),
        signal,
        concurrency: settings.concurrency,
        retries: settings.retries,
        maxLiveSeconds: settings.maxLiveSeconds ?? 3600,
        fetchImpl: fetchWithReferer,
        onProgress: (p) => broadcastProgress({ ...p, jobId: job.id }),
      });
    }

    const filename = typeof result?.filename === 'string' ? result.filename.trim() : '';
    if (!filename) {
      throw new Error('Download finished without a filename');
    }
    if (!result.savedViaNative && (!result.blob || result.blob.size === 0)) {
      throw new Error('Download produced an empty file');
    }
    if (
      streamKind === 'hls' &&
      Number.isFinite(result.segmentCount) &&
      result.segmentCount <= 0
    ) {
      throw new Error('No segments downloaded — refusing empty HLS result');
    }

    const files = Array.isArray(result.filenames) ? result.filenames.filter(Boolean) : [];
    const fileCount =
      Number.isFinite(result.fileCount) && result.fileCount > 0
        ? result.fileCount
        : files.length || 1;
    const unit = streamKind === 'spotify' ? 'tracks' : 'files';
    const savedLabel = fileCount > 1 ? `${fileCount} ${unit}` : filename;

    let downloadId = null;
    if (result.savedViaNative) {
      downloadId = 1;
      updateJob(job.id, {
        status: JobStatus.SAVING,
        percent: 99,
        message:
          fileCount > 1
            ? `Saved ${fileCount} ${unit} to Downloads folder`
            : 'Saved to Downloads folder',
        filename: savedLabel,
        format: result.format,
      });
    } else {
      updateJob(job.id, {
        status: JobStatus.SAVING,
        percent: Math.max(job.percent || 0, 99),
        message: 'Saving…',
        filename,
        bytes: result.bytes,
        format: result.format,
      });

      downloadId = await saveBlob(result.blob, filename, settings.saveAs);
      if (downloadId == null) {
        throw new Error('Browser downloads API did not start (save dialog cancelled?)');
      }
    }

    const finished = updateJob(job.id, {
      status: JobStatus.DONE,
      percent: 100,
      message: `Saved ${savedLabel}`,
      filename: savedLabel,
      bytes: result.bytes,
      format: result.format,
      fileCount,
      finishedAt: Date.now(),
      error: null,
    });

    await recordHistory(finished || { ...job, status: JobStatus.DONE, filename: savedLabel });

    broadcastProgress({
      phase: 'done',
      percent: 100,
      message: `Saved ${savedLabel}`,
      filename: savedLabel,
      jobId: job.id,
    });

    return {
      ok: true,
      jobId: job.id,
      filename: savedLabel,
      filenames: files,
      fileCount,
      format: result.format,
      bytes: result.bytes,
      mimeType: result.mimeType,
      warnings: result.warnings,
      downloadId,
      segmentCount: result.segmentCount,
    };
  } catch (err) {
    const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || err));
    const error = aborted
      ? 'Download cancelled'
      : err instanceof Error
        ? err.message
        : String(err);
    const status = aborted ? JobStatus.CANCELLED : JobStatus.ERROR;
    const finished = updateJob(job.id, {
      status,
      percent: aborted ? job.percent || 0 : 0,
      message: error,
      error: aborted ? null : error,
      finishedAt: Date.now(),
    });
    await recordHistory(finished || { ...job, status, error: aborted ? null : error });
    broadcastProgress({ phase: 'error', percent: 0, message: error, jobId: job.id });
    return { ok: false, error, aborted, jobId: job.id };
  } finally {
    activeAborts.delete(job.id);
  }
}

async function pumpQueue() {
  if (pumpRunning) return;
  pumpRunning = true;
  try {
    const settings = await getSettingsCached();
    const limit = settings.maxParallelDownloads || 2;
    while (true) {
      const runningCount = countRunningJobs(downloadQueue);
      if (runningCount >= limit) break;
      const next = nextQueuedJob(downloadQueue);
      if (!next) break;
      const fresh = downloadQueue.find((j) => j.id === next.id);
      if (!fresh || fresh.status !== JobStatus.QUEUED) continue;

      updateJob(fresh.id, {
        status: JobStatus.DOWNLOADING,
        startedAt: Date.now(),
        percent: 0,
        message: 'Starting download…',
        error: null,
      });

      runJob(fresh)
        .catch((err) => {
          console.warn('[queue] job error', err);
        })
        .finally(() => {
          pumpQueue().catch(() => {});
        });
    }
  } finally {
    pumpRunning = false;
  }
}

async function saveBlob(blob, filename, saveAs) {
  // MV3 service workers lack URL.createObjectURL — saveBlobForDownload
  // uses IndexedDB + offscreen/bridge page for large files (e.g. 700MB+).
  return saveBlobForDownload(blob, filename, saveAs !== false);
}

/**
 * Enrich HLS candidates by fetching playlist body.
 * @param {DetectedStream} stream
 */
async function enrichHls(stream) {
  try {
    const headers = {};
    if (stream.pageUrl) {
      headers['Referer'] = stream.pageUrl;
    }
    let res;
    try {
      res = await fetch(stream.url, { headers });
    } catch {
      res = await fetch(stream.url, { credentials: 'include', headers });
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        res = await fetch(stream.url, { credentials: 'include', headers });
      }
      if (!res.ok) {
        if (
          stream.reason === 'hls-path-heuristic' ||
          stream.reason === 'playlist-path'
        ) {
          stream.downloadable = false;
          stream.kind = 'unknown';
          stream.label = 'Not HLS';
        }
        return stream;
      }
    }
    const text = await res.text();
    if (!looksLikeHlsBody(text)) {
      // Heuristic false positive — demote unless strong signal
      if (stream.reason === 'hls-path-heuristic' || stream.reason === 'playlist-path') {
        stream.downloadable = false;
        stream.kind = 'unknown';
        stream.label = 'Not HLS';
      }
      return stream;
    }
    stream.kind = 'hls';
    stream.downloadable = true;
    stream.parsed = parsePlaylist(text, stream.url);
    if (stream.parsed?.variants?.length) {
      stream.variants = stream.parsed.variants;
    }
    stream.label = stream.parsed?.type === 'master' ? 'HLS Master' : 'HLS';
    stream.confidence = Math.max(stream.confidence || 0, 0.95);
  } catch {
    // keep as-is
  }
  return stream;
}

/**
 * @param {number} tabId
 * @param {string} url
 * @param {object} meta
 */
async function considerUrl(tabId, url, meta = {}) {
  if (!shouldWatchTab(tabId)) return;
  const settings = await getSettingsCached();
  const detection = classifyMediaRequest(url, {
    contentType: meta.contentType,
    contentLength: meta.contentLength,
    smart: settings.smartDetection !== false,
  });
  if (!detection) return;
  // Hide non-downloadable segment noise from the list
  if (detection.kind === 'segment') return;

  const key = `${tabId}:${url}`;
  if (detecting.has(key)) return;
  detecting.add(key);

  try {
    const videoId = detection.videoId || meta.videoId || undefined;
    const pageUrl = meta.pageUrl || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined);
    const isYt = detection.kind === 'youtube' || !!videoId;

    /** @type {DetectedStream} */
    let stream = {
      url: (isYt && pageUrl) ? pageUrl : (detection.cleanUrl || url),
      tabId,
      detectedAt: Date.now(),
      contentType: meta.contentType,
      contentLength: detection.contentLength ?? meta.contentLength,
      kind: isYt ? 'youtube' : detection.kind,
      label: isYt ? 'YouTube' : detection.label,
      confidence: detection.confidence,
      reason: detection.reason,
      downloadable: detection.downloadable,
      source: meta.source || 'network',
      title: meta.pageTitle || meta.title || undefined,
      videoId,
      variants: detection.variants || (isYt ? createYoutubeVariants(false) : undefined),
      pageUrl,
      availableFormats: isYt ? ['mp4', 'mp3'] : (detection.availableFormats || (detection.kind === 'hls' ? ['auto', 'mp4', 'm4a', 'ts'] : ['mp4'])),
    };

    if (detection.kind === 'hls' && detection.downloadable) {
      stream = await enrichHls(stream);
      if (stream.kind === 'unknown') return;
      if (stream.parsed?.segmentFormat === 'fmp4') {
        stream.availableFormats = ['mp4', 'm4a'];
      } else if (stream.parsed?.segmentFormat === 'ts') {
        stream.availableFormats = ['ts', 'm4a'];
      }
      if (stream.parsed?.variants?.length && !stream.variants) {
        stream.variants = stream.parsed.variants;
      }
    }

    // Progressive size gate from settings
    if (
      stream.kind === 'progressive' &&
      typeof stream.contentLength === 'number' &&
      stream.contentLength < (settings.minProgressiveBytes || 0)
    ) {
      return;
    }

    await addStream(tabId, stream);
  } finally {
    detecting.delete(key);
  }
}

async function onNetworkMedia(details) {
  if (!shouldWatchTab(details.tabId) || details.tabId < 0) return;
  const headers = details.responseHeaders;
  let pageTitle = '';
  let pageUrl = '';
  let videoId = '';
  try {
    if (browser.tabs?.get) {
      const tab = await browser.tabs.get(details.tabId);
      pageTitle = tab?.title?.replace(/ - YouTube$/i, '') || tab?.title || '';
      pageUrl = tab?.url || '';
      if (pageUrl) {
        videoId = extractYoutubeVideoId(pageUrl);
      }
    }
  } catch {
    // ignore
  }
  await considerUrl(details.tabId, details.url, {
    contentType: headerValue(headers, 'content-type'),
    contentLength: contentLengthFromHeaders(headers),
    source: 'network',
    pageTitle,
    pageUrl,
    videoId: videoId || undefined,
  });
}

function attachWebRequestListeners() {
  if (!browser.webRequest) return;
  const filter = { urls: ['<all_urls>'] };
  if (browser.webRequest.onCompleted) {
    browser.webRequest.onCompleted.addListener(onNetworkMedia, filter, ['responseHeaders']);
  }
  if (browser.webRequest.onResponseStarted) {
    browser.webRequest.onResponseStarted.addListener(onNetworkMedia, filter, ['responseHeaders']);
  }
}

attachWebRequestListeners();

if (browser.tabs?.onRemoved) {
  browser.tabs.onRemoved.addListener((tabId) => {
    clearStreamsForTab(tabId);
    watchingTabs.delete(tabId);
  });
}

async function injectDomScan(tabId) {
  const settings = await getSettingsCached();
  if (!settings.scanDom || !browser.scripting?.executeScript) return;
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ['content/scan.js'],
    });
  } catch {
    // Restricted pages (chrome://, store, etc.)
  }
}

async function downloadProgressive(url, settings, signal, opts = {}) {
  const jobId = opts.jobId;
  broadcastProgress({ phase: 'download', percent: 5, message: 'Fetching media file…', jobId });
  const cleanUrl = cleanMediaUrl(url);
  let res;
  try {
    res = await fetch(cleanUrl, { signal });
  } catch {
    res = await fetch(cleanUrl, { credentials: 'include', signal });
  }
  if (!res.ok && (res.status === 401 || res.status === 403)) {
    res = await fetch(cleanUrl, { credentials: 'include', signal });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching media`);

  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body?.getReader?.();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let loaded = 0;
  let lastT = Date.now();
  let windowBytes = 0;
  let speedBps = 0;

  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      windowBytes += value.byteLength;
      const now = Date.now();
      const dt = Math.max(50, now - lastT);
      if (dt >= 200 || done) {
        speedBps = (windowBytes / dt) * 1000;
        windowBytes = 0;
        lastT = now;
      }
      const percent = total ? Math.min(99, (loaded / total) * 100) : Math.min(90, 5 + chunks.length);
      broadcastProgress({
        phase: 'download',
        percent,
        loaded,
        bytesLoaded: loaded,
        speedBps: Math.round(speedBps),
        total: total || undefined,
        message: total
          ? `Downloaded ${(loaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`
          : `Downloaded ${(loaded / 1e6).toFixed(1)} MB`,
        jobId,
      });
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    chunks.push(buf);
    loaded = buf.byteLength;
  }

  const rawMime = res.headers.get('content-type') || 'video/mp4';
  const firstChunk = chunks[0] || new Uint8Array(0);
  let mime = rawMime;
  let ext = 'mp4';
  const warnings = [];

  const isAudioRequest =
    opts.format === 'mp3' ||
    opts.format === 'm4a' ||
    /audio\//i.test(rawMime);

  if (isAudioRequest) {
    const resolved = resolveAudioContainer(firstChunk, rawMime, opts.format || 'auto');
    ext = resolved.extension;
    mime = resolved.mimeType;
    if (resolved.warning) warnings.push(resolved.warning);
  } else if (/webm/i.test(rawMime) || /\.webm(?:$|[?#])/i.test(url)) {
    ext = 'webm';
  } else if (/ogg/i.test(rawMime)) {
    ext = 'ogv';
  } else if (/\.mov(?:$|[?#])/i.test(url)) {
    ext = 'mov';
  } else if (/\.mkv(?:$|[?#])/i.test(url)) {
    ext = 'mkv';
  }

  const blob = new Blob(chunks, { type: mime });

  let defaultTitle = 'video';
  if (opts.title) {
    defaultTitle = opts.title;
  } else {
    try {
      const u = new URL(url);
      defaultTitle = u.pathname.split('/').pop()?.split('?')[0]?.replace(/\.[^.]+$/, '') || 'video';
    } catch {
      defaultTitle = 'video';
    }
  }

  const filename = applyFilenameTemplate(settings.filenameTemplate, {
    title: defaultTitle,
    url,
    ext,
  });

  return { blob, filename, format: ext, bytes: loaded, mimeType: mime, warnings };
}

/**
 * @param {any} message
 * @param {chrome.runtime.MessageSender} sender
 */
async function handleMessage(message, sender) {
  const type = message?.type;
  const tabId =
    message?.tabId ??
    sender?.tab?.id ??
    (await browser.tabs.query({ active: true, currentWindow: true }).then((t) => t[0]?.id));

  switch (type) {
    case MSG.GET_SETTINGS: {
      const settings = await getSettingsCached();
      return { ok: true, settings };
    }

    case MSG.SAVE_SETTINGS: {
      const settings = await saveSettings(message.settings || {});
      cachedSettings = settings;
      const proxyResult = await applyProxySettings(settings.proxy);
      return { ok: true, settings, proxy: proxyResult };
    }

    case MSG.TEST_PROXY: {
      const settings = await getSettingsCached();
      if (!settings.proxy.enabled) {
        return { ok: false, error: 'Enable the proxy first, then test' };
      }
      const proxyResult = await applyProxySettings(settings.proxy);
      if (!proxyResult.ok) return { ok: false, error: proxyResult.error, proxy: proxyResult };
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch('https://api.ipify.org?format=json', {
          signal: ctrl.signal,
          cache: 'no-store',
        });
        clearTimeout(timer);
        const data = await res.json();
        return { ok: true, ip: data.ip, proxy: proxyResult };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          proxy: proxyResult,
        };
      }
    }

    case MSG.GET_STREAMS: {
      if (tabId == null) {
        const all = await loadAllStreams();
        return {
          ok: true,
          streams: visibleStreams(all[MANUAL_TAB] || []),
          tabId: null,
          watching: watchingEnabled,
        };
      }
      const streams = await getStreamsForTab(tabId);
      const settings = await getSettingsCached();
      const ytdlpInfo = await checkYtDlpAvailable().catch(() => ({ available: false }));
      return {
        ok: true,
        streams,
        tabId,
        watching: watchingEnabled,
        proxyEnabled: !!settings.proxy?.enabled,
        ytdlpAvailable: !!ytdlpInfo.available,
        spotdlAvailable: !!ytdlpInfo.spotdl,
      };
    }

    case MSG.CLEAR_STREAMS: {
      if (tabId != null) await clearStreamsForTab(tabId);
      const all = await loadAllStreams();
      if (all[MANUAL_TAB]) {
        delete all[MANUAL_TAB];
        await saveAllStreams(all);
      }
      return { ok: true, tabId };
    }

    case MSG.REFRESH_TAB: {
      if (tabId == null) return { ok: false, error: 'No active tab' };
      await clearStreamsForTab(tabId);
      watchingEnabled = true;
      await browser.tabs.reload(tabId);
      // Scan after reload settles
      setTimeout(() => injectDomScan(tabId), 1500);
      return { ok: true, tabId, watching: true };
    }

    case MSG.SCAN_DOM: {
      if (tabId == null) return { ok: false, error: 'No active tab' };
      await injectDomScan(tabId);
      return { ok: true, tabId };
    }

    case MSG.DOM_MEDIA_FOUND:
    case 'domMediaFound': {
      const urls = message.urls || [];
      const fromTab = sender?.tab?.id;
      if (fromTab == null) return { ok: true };
      for (const url of urls) {
        await considerUrl(fromTab, url, {
          source: 'dom',
          pageTitle: message.pageTitle,
          pageUrl: message.pageUrl,
        });
      }
      return { ok: true, count: urls.length };
    }

    case 'youtubeVideoDetected': {
      const fromTab = sender?.tab?.id ?? tabId;
      if (fromTab == null) return { ok: true };
      const { videoId, title, pageUrl } = message;
      if (!videoId) return { ok: true };
      await addStream(fromTab, {
        url: pageUrl || `https://www.youtube.com/watch?v=${videoId}`,
        pageUrl: pageUrl || `https://www.youtube.com/watch?v=${videoId}`,
        tabId: fromTab,
        detectedAt: Date.now(),
        kind: 'youtube',
        label: 'YouTube',
        confidence: 1.0,
        reason: 'youtube-page',
        downloadable: true,
        source: 'dom',
        title: title || 'YouTube Video',
        videoId,
        availableFormats: ['mp4', 'mp3'],
        variants: createYoutubeVariants(false),
      });
      return { ok: true };
    }

    case MSG.YOUTUBE_PLAYLIST_DETECTED: {
      const fromTab = sender?.tab?.id ?? tabId;
      if (fromTab == null) return { ok: true };
      const { playlistId, title, itemCount, playlistUrl } = message;
      if (!playlistId) return { ok: true };
      const canonical = playlistUrl || `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
      await addStream(fromTab, {
        url: canonical,
        pageUrl: canonical,
        playlistUrl: canonical,
        tabId: fromTab,
        detectedAt: Date.now(),
        kind: 'youtube-playlist',
        label: 'YouTube Playlist',
        confidence: 1.0,
        reason: 'youtube-playlist-page',
        downloadable: true,
        source: 'dom',
        title: title || 'YouTube Playlist',
        playlistId,
        playlistTitle: title || 'YouTube Playlist',
        itemCount,
        availableFormats: ['mp4', 'mp3'],
        variants: createYoutubeVariants(false),
      });
      return { ok: true };
    }

    case MSG.YOUTUBE_CHAPTERS_DETECTED: {
      const fromTab = sender?.tab?.id ?? tabId;
      if (fromTab == null) return { ok: true };
      const { videoId, title, chapters, pageUrl } = message;
      if (!videoId || !Array.isArray(chapters) || chapters.length < 2) return { ok: true };
      const canonical = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
      await addStream(fromTab, {
        url: canonical,
        pageUrl: pageUrl || canonical,
        tabId: fromTab,
        detectedAt: Date.now(),
        kind: 'youtube',
        label: 'YouTube',
        confidence: 0.97,
        reason: 'youtube-chapters',
        downloadable: true,
        source: 'dom',
        title: title || 'YouTube video',
        videoId,
        chapters,
        availableFormats: ['mp4', 'mp3'],
        variants: createYoutubeVariants(false),
      });
      return { ok: true };
    }

    case MSG.SPOTIFY_MEDIA_DETECTED: {
      const fromTab = sender?.tab?.id ?? tabId;
      if (fromTab == null) return { ok: true };
      const { spotifyType, spotifyId, title, coverUrl, description } = message;
      if (!spotifyType || !spotifyId) return { ok: true };
      const canonical = `https://open.spotify.com/${spotifyType}/${spotifyId}`;
      await addStream(fromTab, {
        url: canonical,
        pageUrl: message.pageUrl || canonical,
        tabId: fromTab,
        detectedAt: Date.now(),
        kind: 'spotify',
        label: `Spotify ${spotifyLabel(spotifyType)}`,
        confidence: 1.0,
        reason: 'spotify-page',
        downloadable: true,
        source: 'dom',
        title: title || `Spotify ${spotifyLabel(spotifyType)}`,
        spotifyType,
        spotifyId,
        coverUrl: coverUrl || '',
        description: description || '',
        availableFormats: createSpotifyFormats(),
        ...(message.nowPlaying ? { nowPlaying: true } : {}),
      });
      enrichSpotifyStream(fromTab, spotifyType, spotifyId, canonical).catch(() => {});
      return { ok: true };
    }

    case MSG.CHECK_YTDLP: {
      ytdlpCache = null;
      const info = await checkYtDlpAvailable();
      return { ok: true, info };
    }

    case MSG.START_WATCHING: {
      watchingEnabled = true;
      if (message.tabId != null) watchingTabs.add(message.tabId);
      else watchingTabs.clear();
      if (tabId != null) await injectDomScan(tabId);
      return { ok: true, watching: true };
    }

    case MSG.STOP_WATCHING: {
      if (message.tabId != null) watchingTabs.delete(message.tabId);
      else {
        watchingEnabled = false;
        watchingTabs.clear();
      }
      return { ok: true, watching: watchingEnabled };
    }

    case MSG.INSPECT_SOURCE: {
      const raw = String(message.url || '').trim();
      if (!raw) return { ok: false, error: 'url required' };
      const settings = await getSettingsCached();
      try {
        const source = await inspectSource(raw, {
          native: nativeInspectorAdapter(settings),
          proxy: formatProxyUrl(settings.proxy) || '',
        });
        const stream = {
          ...source,
          url: source.url || raw,
          pageUrl: source.pageUrl || source.url || raw,
          title: source.title || raw,
          tabId: MANUAL_TAB,
          detectedAt: Date.now(),
          source: 'manual',
          downloadable: source.downloadable !== false,
          availableFormats: source.formats || [],
        };
        await addStream(MANUAL_TAB, stream);
        notifyStreamsUpdated(MANUAL_TAB);
        return { ok: true, source, stream };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    case MSG.SEARCH_SOURCES: {
      const query = String(message.query || '').trim();
      if (!query) return { ok: false, error: 'query required' };
      const settings = await getSettingsCached();
      try {
        const results = await searchSources(query, {
          native: nativeInspectorAdapter(settings),
          limit: Math.max(1, Math.min(25, Number(message.limit) || 10)),
          includeAdult: !!message.includeAdult,
        });
        return { ok: true, results };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    case MSG.INSPECT_PLAYLIST: {
      if (!message.url) return { ok: false, error: 'url required' };
      try {
        const fetchWithReferer = (input, init = {}) => {
          const headers = new Headers(init.headers || {});
          if (message.pageUrl && !headers.has('Referer')) {
            headers.set('Referer', message.pageUrl);
          }
          return fetch(input, { ...init, headers });
        };
        const info = await inspectPlaylist(message.url, fetchWithReferer);
        const tabId = message.tabId;
        if (tabId != null && info?.variants?.length) {
          const all = await loadAllStreams();
          const list = all[String(tabId)] || [];
          const s = list.find((item) => item.url === message.url);
          if (s) {
            s.variants = info.variants;
            s.parsed = {
              type: info.type,
              variants: info.variants,
              segmentFormat: info.segmentFormat,
              encrypted: info.encrypted,
              encryptionMethod: info.encryptionMethod,
            };
            all[String(tabId)] = list;
            await saveAllStreams(all);
          }
        }
        return { ok: true, info };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case MSG.GET_QUEUE: {
      const activeIds = [...activeAborts.keys()];
      return {
        ok: true,
        queue: serializeQueue(downloadQueue),
        activeJobId: activeIds[0] || null,
        activeJobIds: activeIds,
      };
    }

    case MSG.CLEAR_COMPLETED_QUEUE: {
      downloadQueue = clearCompletedJobs(downloadQueue);
      broadcastQueue();
      return { ok: true, queue: serializeQueue(downloadQueue) };
    }

    case MSG.GET_HISTORY: {
      const history = await loadHistory();
      return { ok: true, history };
    }

    case MSG.CLEAR_HISTORY: {
      await saveHistory([]);
      return { ok: true, history: [] };
    }

    case MSG.CANCEL_DOWNLOAD: {
      const id = message.id || message.jobId;
      if (!id) {
        let anyCancelled = false;
        for (const [jobId, ctrl] of activeAborts) {
          ctrl.abort();
          anyCancelled = true;
        }
        activeAborts.clear();
        return { ok: true, cancelled: anyCancelled };
      }

      const ctrl = activeAborts.get(id);
      const { queue, cancelled } = cancelJob(downloadQueue, id);
      downloadQueue = queue;
      if (ctrl) {
        ctrl.abort();
        activeAborts.delete(id);
      }
      broadcastQueue();

      // Queued cancels never enter runJob — persist them here.
      // In-progress cancels are recorded when runJob finishes.
      if (cancelled && !ctrl) {
        const job = downloadQueue.find((j) => j.id === id);
        if (job && isTerminalStatus(job.status)) {
          await recordHistory(job);
        }
      }

      pumpQueue().catch(() => {});
      return { ok: true, cancelled, queue: serializeQueue(downloadQueue) };
    }

    case MSG.ENQUEUE_DOWNLOAD:
    case MSG.DOWNLOAD_STREAM: {
      const {
        url,
        pageUrl,
        selectedVariantUrl,
        format,
        filename,
        kind,
        title,
        spotifyType,
        spotifyId,
        coverUrl,
        description,
        trackCount,
        chapterTitle,
        sectionStart,
        sectionEnd,
        chapterIndex,
      } = message;
      if (!url) return { ok: false, error: 'url required' };

      const job = enqueueDownloadJob({
        url,
        pageUrl: pageUrl || undefined,
        selectedVariantUrl: selectedVariantUrl || undefined,
        format,
        filename,
        kind: kind || 'hls',
        title: title || undefined,
        spotifyType: spotifyType || undefined,
        spotifyId: spotifyId || undefined,
        coverUrl: coverUrl || undefined,
        description: description || undefined,
        trackCount: trackCount || undefined,
        chapterTitle: chapterTitle || undefined,
        sectionStart: Number.isFinite(sectionStart) ? sectionStart : undefined,
        sectionEnd: Number.isFinite(sectionEnd) ? sectionEnd : undefined,
        chapterIndex: Number.isFinite(chapterIndex) ? chapterIndex : undefined,
      });

      // IMPORTANT: this is enqueue-only. Do NOT claim a file was saved here.
      // Popup must watch QUEUE_UPDATED / job status for real completion + filename.
      return {
        ok: true,
        queued: true,
        jobId: job.id,
        filename: null,
        queue: serializeQueue(downloadQueue),
      };
    }

    default:
      return { ok: false, error: `unknown message type: ${type}` };
  }
}

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  return true;
});

// Restore proxy on worker boot
loadSettings()
  .then(async (settings) => {
    cachedSettings = settings;
    if (settings.proxy?.enabled) {
      await applyProxySettings(settings.proxy);
    }
  })
  .catch(() => {});

console.info('[browser-video-downloader] background ready');
