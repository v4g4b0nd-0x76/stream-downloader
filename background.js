/**
 * Background service worker — HLS stream detection and message routing.
 * MV3 ES-module service worker (manifest background.type = "module").
 */

import { browser } from './lib/browser.js';
import { MSG } from './lib/messages.js';
import { parsePlaylist } from './lib/m3u8-parser.js';
import { downloadHls, createDownloadObjectUrl, inspectPlaylist } from './download/hls-downloader.js';

/** @typedef {{ url: string, tabId: number, detectedAt: number, contentType?: string, parsed?: object }} DetectedStream */

/** In-memory fallback when session storage is unavailable. */
const memoryStreams = new Map();

/** Tabs currently being watched for m3u8 traffic. Empty set = watch all. */
const watchingTabs = new Set();

/** Whether detection listeners are active. */
let watchingEnabled = true;

/** In-flight detection keys (`tabId:url`) to avoid double work from dual listeners. */
const detecting = new Set();

/** @type {AbortController|null} */
let activeDownloadAbort = null;

const STORAGE_KEY = 'detectedStreams';

/**
 * @returns {Promise<Record<string, DetectedStream[]>>}
 */
async function loadAllStreams() {
  try {
    if (browser.storage?.session) {
      const data = await browser.storage.session.get(STORAGE_KEY);
      return data[STORAGE_KEY] || {};
    }
  } catch {
    // fall through to memory
  }
  /** @type {Record<string, DetectedStream[]>} */
  const out = {};
  for (const [tabId, streams] of memoryStreams) {
    out[String(tabId)] = streams;
  }
  return out;
}

/**
 * @param {Record<string, DetectedStream[]>} all
 */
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

/**
 * @param {number} tabId
 * @returns {Promise<DetectedStream[]>}
 */
async function getStreamsForTab(tabId) {
  const all = await loadAllStreams();
  return all[String(tabId)] || [];
}

/**
 * @param {number} tabId
 * @param {DetectedStream} stream
 */
async function addStream(tabId, stream) {
  const all = await loadAllStreams();
  const key = String(tabId);
  const list = all[key] ? [...all[key]] : [];
  if (list.some((s) => s.url === stream.url)) return;
  list.push(stream);
  all[key] = list;
  await saveAllStreams(all);
}

/**
 * @param {number} tabId
 */
async function clearStreamsForTab(tabId) {
  const all = await loadAllStreams();
  delete all[String(tabId)];
  await saveAllStreams(all);
}

/**
 * True if the URL looks like an HLS playlist.
 * @param {string} url
 */
function isM3u8Url(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    const path = u.pathname.toLowerCase();
    if (path.endsWith('.m3u8')) return true;
    if (/\.m3u8($|[?#])/i.test(url)) return true;
    return false;
  } catch {
    return /\.m3u8/i.test(url);
  }
}

/**
 * @param {number | undefined} tabId
 */
function shouldWatchTab(tabId) {
  if (!watchingEnabled) return false;
  if (tabId == null || tabId < 0) return false;
  if (watchingTabs.size === 0) return true;
  return watchingTabs.has(tabId);
}

/**
 * @param {object} progress
 */
function broadcastProgress(progress) {
  browser.runtime
    .sendMessage({ type: MSG.DOWNLOAD_PROGRESS, ...progress })
    .catch(() => {
      // Popup may be closed
    });
}

/**
 * Save a blob via the downloads API (works in both Chrome and Firefox MV3).
 * @param {Blob} blob
 * @param {string} filename
 */
async function saveBlob(blob, filename) {
  const { objectUrl, revoke } = createDownloadObjectUrl(blob, filename);
  try {
    const downloadId = await browser.downloads.download({
      url: objectUrl,
      filename,
      saveAs: true,
      conflictAction: 'uniquify',
    });
    // Keep the object URL alive until the download starts.
    const onChanged = (delta) => {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') {
        browser.downloads.onChanged.removeListener(onChanged);
        setTimeout(revoke, 2000);
      }
    };
    if (browser.downloads?.onChanged) {
      browser.downloads.onChanged.addListener(onChanged);
    } else {
      setTimeout(revoke, 60_000);
    }
    return downloadId;
  } catch (err) {
    revoke();
    throw err;
  }
}

/**
 * Handle a completed / response-started request that may be an m3u8.
 * @param {chrome.webRequest.WebResponseCacheDetails | chrome.webRequest.WebResponseHeadersDetails} details
 */
async function onPossibleM3u8(details) {
  if (!shouldWatchTab(details.tabId)) return;
  if (details.tabId < 0) return;

  const url = details.url;
  const contentType =
    'responseHeaders' in details && details.responseHeaders
      ? details.responseHeaders.find((h) => h.name.toLowerCase() === 'content-type')?.value
      : undefined;

  const looksLikePlaylist =
    isM3u8Url(url) ||
    (contentType && /application\/(vnd\.apple\.mpegurl|x-mpegURL|mpegurl)/i.test(contentType));

  if (!looksLikePlaylist) return;

  const key = `${details.tabId}:${url}`;
  if (detecting.has(key)) return;
  detecting.add(key);

  try {
    /** @type {DetectedStream} */
    const stream = {
      url,
      tabId: details.tabId,
      detectedAt: Date.now(),
      contentType,
    };

    try {
      const res = await fetch(url, { credentials: 'include' });
      if (res.ok) {
        const text = await res.text();
        if (text.includes('#EXTM3U')) {
          stream.parsed = parsePlaylist(text, url);
        }
      }
    } catch {
      // Detection still recorded; parsing is optional enrichment
    }

    await addStream(details.tabId, stream);
  } finally {
    detecting.delete(key);
  }
}

function attachWebRequestListeners() {
  if (!browser.webRequest) return;

  const filter = { urls: ['<all_urls>'] };

  if (browser.webRequest.onCompleted) {
    browser.webRequest.onCompleted.addListener(onPossibleM3u8, filter, ['responseHeaders']);
  }
  if (browser.webRequest.onResponseStarted) {
    browser.webRequest.onResponseStarted.addListener(onPossibleM3u8, filter, ['responseHeaders']);
  }
}

attachWebRequestListeners();

if (browser.tabs?.onRemoved) {
  browser.tabs.onRemoved.addListener((tabId) => {
    clearStreamsForTab(tabId);
    watchingTabs.delete(tabId);
  });
}

/**
 * @param {any} message
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<any>}
 */
async function handleMessage(message, sender) {
  const type = message?.type;
  const tabId =
    message?.tabId ??
    sender?.tab?.id ??
    (await browser.tabs.query({ active: true, currentWindow: true }).then((tabs) => tabs[0]?.id));

  switch (type) {
    case MSG.GET_STREAMS: {
      if (tabId == null) return { ok: true, streams: [], tabId: null, watching: watchingEnabled };
      const streams = await getStreamsForTab(tabId);
      return { ok: true, streams, tabId, watching: watchingEnabled };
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
      return { ok: true, tabId, watching: true };
    }

    case MSG.START_WATCHING: {
      watchingEnabled = true;
      if (message.tabId != null) {
        watchingTabs.add(message.tabId);
      } else {
        watchingTabs.clear();
      }
      return { ok: true, watching: true };
    }

    case MSG.STOP_WATCHING: {
      if (message.tabId != null) {
        watchingTabs.delete(message.tabId);
      } else {
        watchingEnabled = false;
        watchingTabs.clear();
      }
      return { ok: true, watching: watchingEnabled };
    }

    case MSG.INSPECT_PLAYLIST: {
      const { url } = message;
      if (!url) return { ok: false, error: 'url required' };
      try {
        const info = await inspectPlaylist(url);
        return { ok: true, info };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    case MSG.CANCEL_DOWNLOAD: {
      if (activeDownloadAbort) {
        activeDownloadAbort.abort();
        activeDownloadAbort = null;
      }
      return { ok: true };
    }

    case MSG.DOWNLOAD_STREAM: {
      const { url, selectedVariantUrl, format = 'auto', filename } = message;
      if (!url) return { ok: false, error: 'url required' };

      if (activeDownloadAbort) {
        activeDownloadAbort.abort();
      }
      activeDownloadAbort = new AbortController();
      const { signal } = activeDownloadAbort;

      try {
        broadcastProgress({
          phase: 'inspect',
          percent: 0,
          message: 'Starting download…',
        });

        const result = await downloadHls({
          masterUrl: url,
          mediaUrl: url,
          selectedVariantUrl: selectedVariantUrl || undefined,
          format,
          filename,
          signal,
          concurrency: 6,
          onProgress: (p) => broadcastProgress(p),
        });

        const downloadId = await saveBlob(result.blob, result.filename);

        broadcastProgress({
          phase: 'done',
          percent: 100,
          message: `Saved ${result.filename}`,
          filename: result.filename,
        });

        activeDownloadAbort = null;
        return {
          ok: true,
          filename: result.filename,
          format: result.format,
          bytes: result.bytes,
          mimeType: result.mimeType,
          warnings: result.warnings,
          downloadId,
        };
      } catch (err) {
        activeDownloadAbort = null;
        const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || err));
        const error = aborted
          ? 'Download cancelled'
          : err instanceof Error
            ? err.message
            : String(err);
        broadcastProgress({
          phase: 'error',
          percent: 0,
          message: error,
        });
        return { ok: false, error, aborted };
      }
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

console.info('[browser-video-downloader] background ready');
