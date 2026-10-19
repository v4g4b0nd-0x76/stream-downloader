/**
 * Offscreen / bridge page — has DOM + URL.createObjectURL (unlike the SW).
 *
 * Chrome offscreen documents often lack chrome.downloads, so the default path
 * only prepares a blob: URL and lets the service worker call downloads.download.
 * The ?bridge=1 popup path can call downloads itself (full extension page).
 */

import { browser } from '../lib/browser.js';
import { getBlob, deleteBlob } from '../lib/blob-store.js';

const api = browser;

/** @type {Map<string, string>} blobId → objectUrl */
const liveUrls = new Map();

/**
 * @param {string} blobId
 * @returns {Promise<{ objectUrl: string, filename: string, mimeType: string, size: number }>}
 */
async function prepareObjectUrl(blobId) {
  const record = await getBlob(blobId);
  if (!record?.blob) {
    throw new Error('Temporary video blob not found (may have expired)');
  }
  if (typeof URL?.createObjectURL !== 'function') {
    throw new Error('URL.createObjectURL unavailable in download bridge');
  }

  // Revoke previous URL for this id if any
  const prev = liveUrls.get(blobId);
  if (prev) {
    try {
      URL.revokeObjectURL(prev);
    } catch {
      // ignore
    }
  }

  const objectUrl = URL.createObjectURL(record.blob);
  liveUrls.set(blobId, objectUrl);
  return {
    objectUrl,
    filename: record.filename || 'video.bin',
    mimeType: record.mimeType || record.blob.type || 'application/octet-stream',
    size: record.blob.size,
  };
}

/**
 * Full save path for bridge popup (has downloads API).
 * @param {string} blobId
 * @param {string} filename
 * @param {boolean} saveAs
 */
async function saveFromStore(blobId, filename, saveAs) {
  const prepared = await prepareObjectUrl(blobId);
  const name = filename || prepared.filename;

  if (!api?.downloads?.download) {
    // Hand URL back to SW instead
    return {
      mode: 'url',
      objectUrl: prepared.objectUrl,
      filename: name,
      blobId,
    };
  }

  try {
    const downloadId = await api.downloads.download({
      url: prepared.objectUrl,
      filename: name,
      saveAs: saveAs !== false,
      conflictAction: 'uniquify',
    });
    if (downloadId == null) {
      throw new Error('Save cancelled or downloads API returned no id');
    }
    scheduleCleanup(blobId, downloadId);
    return { mode: 'downloaded', downloadId, blobId };
  } catch (err) {
    revokeUrl(blobId);
    await deleteBlob(blobId).catch(() => {});
    const msg = err instanceof Error ? err.message : String(err);
    if (/cancel|user/i.test(msg)) throw new Error('Save dialog cancelled');
    throw err instanceof Error ? err : new Error(msg);
  }
}

function revokeUrl(blobId) {
  const url = liveUrls.get(blobId);
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // ignore
  }
  liveUrls.delete(blobId);
}

function scheduleCleanup(blobId, downloadId) {
  const finish = () => {
    setTimeout(async () => {
      revokeUrl(blobId);
      await deleteBlob(blobId).catch(() => {});
    }, 30_000);
  };

  if (!api.downloads?.onChanged) {
    finish();
    return;
  }

  const onChanged = (delta) => {
    if (delta.id !== downloadId) return;
    if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') {
      api.downloads.onChanged.removeListener(onChanged);
      finish();
    }
  };
  api.downloads.onChanged.addListener(onChanged);
}

api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message?.type) return;

  if (message.type === 'offscreenPrepareUrl') {
    prepareObjectUrl(message.blobId)
      .then((prepared) => sendResponse({ ok: true, ...prepared }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return true;
  }

  if (message.type === 'offscreenRevokeUrl') {
    revokeUrl(message.blobId);
    deleteBlob(message.blobId).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  // Legacy / bridge: try full save when downloads exists
  if (message.type === 'offscreenSaveBlob') {
    saveFromStore(message.blobId, message.filename, message.saveAs !== false)
      .then((result) => {
        if (result.mode === 'downloaded') {
          sendResponse({ ok: true, downloadId: result.downloadId });
        } else {
          sendResponse({
            ok: true,
            needsSwDownload: true,
            objectUrl: result.objectUrl,
            filename: result.filename,
            blobId: result.blobId,
          });
        }
      })
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return true;
  }
});

async function maybeRunBridgeFromQuery() {
  const params = new URLSearchParams(location.search);
  if (params.get('bridge') !== '1') return;
  const blobId = params.get('blobId');
  const filename = params.get('filename') || 'video.bin';
  const saveAs = params.get('saveAs') !== '0';
  if (!blobId) return;

  try {
    // Prefer SW download if this page lacks downloads API
    if (!api?.downloads?.download) {
      const prepared = await prepareObjectUrl(blobId);
      await api.runtime.sendMessage({
        type: 'bridgeSaveResult',
        blobId,
        ok: true,
        needsSwDownload: true,
        objectUrl: prepared.objectUrl,
        filename: filename || prepared.filename,
      });
      document.body.textContent = 'Handed off to extension…';
      return;
    }

    const result = await saveFromStore(blobId, filename, saveAs);
    if (result.mode === 'downloaded') {
      await api.runtime.sendMessage({
        type: 'bridgeSaveResult',
        blobId,
        ok: true,
        downloadId: result.downloadId,
      });
      document.body.textContent = 'Download started — you can close this window.';
      setTimeout(() => window.close(), 800);
    } else {
      await api.runtime.sendMessage({
        type: 'bridgeSaveResult',
        blobId,
        ok: true,
        needsSwDownload: true,
        objectUrl: result.objectUrl,
        filename: result.filename,
      });
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await api.runtime
      .sendMessage({ type: 'bridgeSaveResult', blobId, ok: false, error })
      .catch(() => {});
    document.body.textContent = `Save failed: ${error}`;
  }
}

maybeRunBridgeFromQuery().catch((err) => {
  document.body.textContent = err instanceof Error ? err.message : String(err);
});
