/**
 * Background service worker — smart media detection, settings, proxy, downloads.
 */

import { browser } from './lib/browser.js';
import { MSG } from './lib/messages.js';
import { parsePlaylist } from './lib/m3u8-parser.js';
import { downloadHls, inspectPlaylist } from './download/hls-downloader.js';
import { saveBlobForDownload } from './lib/save-download.js';
import {
  loadSettings,
  saveSettings,
  applyFilenameTemplate,
} from './lib/settings.js';
import { applyProxySettings } from './lib/proxy.js';
import {
  classifyMediaRequest,
  looksLikeHlsBody,
  detectionRank,
} from './lib/smart-detect.js';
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
 * }} DetectedStream
 */

const memoryStreams = new Map();
const watchingTabs = new Set();
let watchingEnabled = true;
const detecting = new Set();
/** @type {AbortController|null} */
let activeDownloadAbort = null;
/** @type {string|null} */
let activeJobId = null;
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
    memoryStreams.set(Number(tabId), streams);
  }
}

async function getStreamsForTab(tabId) {
  const all = await loadAllStreams();
  const list = all[String(tabId)] || [];
  return [...list].sort((a, b) => detectionRank(b) - detectionRank(a));
}

function notifyStreamsUpdated(tabId) {
  browser.runtime
    .sendMessage({ type: MSG.STREAMS_UPDATED, tabId })
    .catch(() => {});
}

async function addStream(tabId, stream) {
  const all = await loadAllStreams();
  const key = String(tabId);
  const list = all[key] ? [...all[key]] : [];
  const idx = list.findIndex((s) => s.url === stream.url);
  let changed = false;
  if (idx >= 0) {
    const prev = list[idx];
    const next = { ...prev, ...stream, detectedAt: prev.detectedAt };
    // Skip write/notify if nothing meaningful changed (stops popup flicker)
    const same =
      prev.kind === next.kind &&
      prev.label === next.label &&
      prev.downloadable === next.downloadable &&
      prev.contentType === next.contentType &&
      prev.parsed?.type === next.parsed?.type &&
      prev.parsed?.encrypted === next.parsed?.encrypted &&
      (prev.parsed?.variants?.length || 0) === (next.parsed?.variants?.length || 0) &&
      (prev.parsed?.segments?.length || 0) === (next.parsed?.segments?.length || 0);
    if (same) return;
    list[idx] = next;
    changed = true;
  } else {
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
  if (activeJobId && progress) {
    const job = downloadQueue.find((j) => j.id === activeJobId);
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
        trace: appendTrace(job.trace, message),
      };
      if (progress.phase && progress.phase !== 'done' && progress.phase !== 'error') {
        patch.status = statusFromPhase(progress.phase);
      }
      updateJob(activeJobId, patch, { throttle: true });
    }
  }
  browser.runtime
    .sendMessage({ type: MSG.DOWNLOAD_PROGRESS, jobId: activeJobId, ...progress })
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
    filename: opts.filename || '',
    format: opts.format || 'auto',
    kind: opts.kind || 'hls',
    selectedVariantUrl: opts.selectedVariantUrl,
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

async function runJob(job) {
  const settings = await getSettingsCached();
  activeDownloadAbort = new AbortController();
  activeJobId = job.id;
  const { signal } = activeDownloadAbort;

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

    if (streamKind === 'progressive') {
      result = await downloadProgressive(job.url, settings, signal);
    } else if (streamKind === 'dash') {
      throw new Error('DASH (.mpd) download is not supported yet — use HLS when available');
    } else {
          result = await downloadHls({
            masterUrl: job.url,
            mediaUrl: job.url,
            selectedVariantUrl: job.selectedVariantUrl || undefined,
            format: job.format || settings.defaultFormat || 'auto',
            filename:
              job.filename ||
              applyFilenameTemplate(settings.filenameTemplate, {
                title: 'video',
                url: job.url,
                ext: job.format === 'ts' ? 'ts' : 'mp4',
              }),
            signal,
            concurrency: settings.concurrency,
            retries: settings.retries,
            maxLiveSeconds: settings.maxLiveSeconds ?? 3600,
            onProgress: (p) => broadcastProgress({ ...p, jobId: job.id }),
          });
        }

    const filename = typeof result?.filename === 'string' ? result.filename.trim() : '';
    if (!filename) {
      throw new Error('Download finished without a filename');
    }
    if (!result.blob || result.blob.size === 0) {
      throw new Error('Download produced an empty file');
    }
    if (
      streamKind !== 'progressive' &&
      Number.isFinite(result.segmentCount) &&
      result.segmentCount <= 0
    ) {
      throw new Error('No segments downloaded — refusing empty HLS result');
    }

    updateJob(job.id, {
      status: JobStatus.SAVING,
      percent: Math.max(job.percent || 0, 99),
      message: 'Saving…',
      filename,
      bytes: result.bytes,
      format: result.format,
    });

    const downloadId = await saveBlob(result.blob, filename, settings.saveAs);
    if (downloadId == null) {
      throw new Error('Browser downloads API did not start (save dialog cancelled?)');
    }

    const finished = updateJob(job.id, {
      status: JobStatus.DONE,
      percent: 100,
      message: `Saved ${filename}`,
      filename,
      bytes: result.bytes,
      format: result.format,
      finishedAt: Date.now(),
      error: null,
    });

    await recordHistory(finished || { ...job, status: JobStatus.DONE, filename });

    broadcastProgress({
      phase: 'done',
      percent: 100,
      message: `Saved ${filename}`,
      filename,
      jobId: job.id,
    });

    return {
      ok: true,
      jobId: job.id,
      filename,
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
    broadcastProgress({ phase: aborted ? 'error' : 'error', percent: 0, message: error, jobId: job.id });
    return { ok: false, error, aborted, jobId: job.id };
  } finally {
    if (activeJobId === job.id) {
      activeDownloadAbort = null;
      activeJobId = null;
    }
  }
}

async function pumpQueue() {
  if (pumpRunning) return;
  pumpRunning = true;
  try {
    while (true) {
      if (hasRunningJob(downloadQueue)) break;
      const next = nextQueuedJob(downloadQueue);
      if (!next) break;
      // Re-check — may have been cancelled between pick and run
      const fresh = downloadQueue.find((j) => j.id === next.id);
      if (!fresh || fresh.status !== JobStatus.QUEUED) continue;
      await runJob(fresh);
    }
  } finally {
    pumpRunning = false;
    // Another enqueue may have raced while we were finishing
    if (nextQueuedJob(downloadQueue) && !hasRunningJob(downloadQueue)) {
      pumpQueue().catch(() => {});
    }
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
    const res = await fetch(stream.url, { credentials: 'include' });
    if (!res.ok) return stream;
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
    /** @type {DetectedStream} */
    let stream = {
      url,
      tabId,
      detectedAt: Date.now(),
      contentType: meta.contentType,
      contentLength: meta.contentLength,
      kind: detection.kind,
      label: detection.label,
      confidence: detection.confidence,
      reason: detection.reason,
      downloadable: detection.downloadable,
      source: meta.source || 'network',
    };

    if (detection.kind === 'hls' && detection.downloadable) {
      stream = await enrichHls(stream);
      if (stream.kind === 'unknown') return;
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
  await considerUrl(details.tabId, details.url, {
    contentType: headerValue(headers, 'content-type'),
    contentLength: contentLengthFromHeaders(headers),
    source: 'network',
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

async function downloadProgressive(url, settings, signal) {
  broadcastProgress({ phase: 'download', percent: 5, message: 'Fetching video file…' });
  const res = await fetch(url, { credentials: 'include', signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching video`);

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
      });
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    chunks.push(buf);
    loaded = buf.byteLength;
  }

  const mime = res.headers.get('content-type') || 'video/mp4';
  const blob = new Blob(chunks, { type: mime });
  let ext = 'mp4';
  if (/webm/i.test(mime) || /\.webm(?:$|[?#])/i.test(url)) ext = 'webm';
  else if (/ogg/i.test(mime)) ext = 'ogv';
  else if (/\.mov(?:$|[?#])/i.test(url)) ext = 'mov';
  else if (/\.mkv(?:$|[?#])/i.test(url)) ext = 'mkv';

  const filename = applyFilenameTemplate(settings.filenameTemplate, {
    title: url.split('/').pop()?.split('?')[0]?.replace(/\.[^.]+$/, '') || 'video',
    url,
    ext,
  });

  return { blob, filename, format: ext, bytes: loaded, mimeType: mime, warnings: [] };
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
      if (tabId == null) return { ok: true, streams: [], tabId: null, watching: watchingEnabled };
      const streams = await getStreamsForTab(tabId);
      const settings = await getSettingsCached();
      return {
        ok: true,
        streams,
        tabId,
        watching: watchingEnabled,
        proxyEnabled: !!settings.proxy?.enabled,
      };
    }

    case MSG.CLEAR_STREAMS: {
      if (tabId != null) await clearStreamsForTab(tabId);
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
        await considerUrl(fromTab, url, { source: 'dom' });
      }
      return { ok: true, count: urls.length };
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

    case MSG.INSPECT_PLAYLIST: {
      if (!message.url) return { ok: false, error: 'url required' };
      try {
        return { ok: true, info: await inspectPlaylist(message.url) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case MSG.GET_QUEUE: {
      return { ok: true, queue: serializeQueue(downloadQueue), activeJobId };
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
      const id = message.id || message.jobId || activeJobId;
      if (!id) {
        if (activeDownloadAbort) {
          activeDownloadAbort.abort();
          activeDownloadAbort = null;
        }
        return { ok: true, cancelled: false };
      }

      const wasRunning = activeJobId === id;
      const { queue, cancelled } = cancelJob(downloadQueue, id);
      downloadQueue = queue;
      if (cancelled && wasRunning && activeDownloadAbort) {
        activeDownloadAbort.abort();
      }
      broadcastQueue();

      // Queued cancels never enter runJob — persist them here.
      // In-progress cancels are recorded when runJob finishes.
      if (cancelled && !wasRunning) {
        const job = downloadQueue.find((j) => j.id === id);
        if (job && isTerminalStatus(job.status)) {
          await recordHistory(job);
        }
      }

      return { ok: true, cancelled, queue: serializeQueue(downloadQueue) };
    }

    case MSG.ENQUEUE_DOWNLOAD:
    case MSG.DOWNLOAD_STREAM: {
      const { url, selectedVariantUrl, format, filename, kind } = message;
      if (!url) return { ok: false, error: 'url required' };

      const job = enqueueDownloadJob({
        url,
        selectedVariantUrl: selectedVariantUrl || undefined,
        format,
        filename,
        kind: kind || 'hls',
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
