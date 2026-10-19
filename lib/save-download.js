/**
 * Save a Blob via chrome.downloads from MV3 service workers.
 *
 * Chrome SW has no URL.createObjectURL. We stash the blob in IndexedDB,
 * ask an offscreen/bridge page to create a blob: URL, then the SERVICE WORKER
 * calls chrome.downloads.download (offscreen often lacks the downloads API).
 */

import { browser } from './browser.js';
import { putBlob, deleteBlob, newBlobId } from './blob-store.js';

const OFFSCREEN_URL = 'offscreen/offscreen.html';
const BRIDGE_URL = 'offscreen/offscreen.html';

function canCreateObjectUrl() {
  try {
    return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  } catch {
    return false;
  }
}

function downloadsApi() {
  return browser?.downloads?.download ? browser.downloads : null;
}

/**
 * @param {Blob} blob
 * @param {string} filename
 * @param {boolean} [saveAs]
 * @returns {Promise<number>} download id
 */
export async function saveBlobForDownload(blob, filename, saveAs = true) {
  const safeName =
    typeof filename === 'string' && filename.trim()
      ? filename.trim().replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '') || 'video.bin'
      : 'video.bin';

  if (!blob || blob.size === 0) {
    throw new Error('Cannot save empty blob');
  }

  const dl = downloadsApi();
  if (!dl) {
    throw new Error(
      'chrome.downloads API is unavailable. Reload the extension and ensure the "downloads" permission is granted.',
    );
  }

  // Fast path when createObjectURL exists in this context
  if (canCreateObjectUrl()) {
    return downloadViaObjectUrl(blob, safeName, saveAs);
  }

  const id = newBlobId();
  await putBlob(id, blob, safeName, blob.type);

  try {
    if (browser?.offscreen?.createDocument) {
      await ensureOffscreenDocument();
      const prepared = await sendOffscreen({
        type: 'offscreenPrepareUrl',
        blobId: id,
      });
      if (!prepared?.ok || !prepared.objectUrl) {
        throw new Error(prepared?.error || 'Offscreen failed to create blob URL');
      }

      try {
        const downloadId = await startDownload(prepared.objectUrl, safeName, saveAs);
        watchAndCleanup(downloadId, id);
        return downloadId;
      } catch (err) {
        await sendOffscreen({ type: 'offscreenRevokeUrl', blobId: id }).catch(() => {});
        throw err;
      }
    }

    // No offscreen API — bridge popup/page
    return await downloadViaBridgePage(id, safeName, saveAs !== false);
  } catch (err) {
    await deleteBlob(id).catch(() => {});
    throw normalizeSaveError(err);
  }
}

/**
 * @param {string} url
 * @param {string} filename
 * @param {boolean} saveAs
 */
async function startDownload(url, filename, saveAs) {
  const dl = downloadsApi();
  if (!dl) {
    throw new Error('chrome.downloads.download is undefined in the service worker');
  }
  const downloadId = await dl.download({
    url,
    filename,
    saveAs: saveAs !== false,
    conflictAction: 'uniquify',
  });
  if (downloadId == null) {
    throw new Error('Save cancelled or downloads API returned no id');
  }
  return downloadId;
}

/**
 * @param {Blob} blob
 * @param {string} filename
 * @param {boolean} saveAs
 */
async function downloadViaObjectUrl(blob, filename, saveAs) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const downloadId = await startDownload(objectUrl, filename, saveAs);
    watchAndRevoke(downloadId, () => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    });
    return downloadId;
  } catch (err) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // ignore
    }
    throw normalizeSaveError(err);
  }
}

/**
 * @param {string} blobId
 * @param {string} filename
 * @param {boolean} saveAs
 */
async function downloadViaBridgePage(blobId, filename, saveAs) {
  const url =
    browser.runtime.getURL(BRIDGE_URL) +
    `?blobId=${encodeURIComponent(blobId)}` +
    `&filename=${encodeURIComponent(filename)}` +
    `&saveAs=${saveAs ? '1' : '0'}` +
    `&bridge=1`;

  /** @type {number|null} */
  let windowId = null;
  try {
    if (browser.windows?.create) {
      const win = await browser.windows.create({
        url,
        type: 'popup',
        width: 360,
        height: 140,
        focused: true,
      });
      windowId = win?.id ?? null;
    } else {
      await browser.tabs.create({ url, active: true });
    }
  } catch (err) {
    throw new Error(
      `Cannot open download bridge: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return waitForBridgeResult(blobId, windowId, filename, saveAs);
}

/**
 * @param {string} blobId
 * @param {number|null} windowId
 * @param {string} filename
 * @param {boolean} saveAs
 */
function waitForBridgeResult(blobId, windowId, filename, saveAs) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for download bridge'));
    }, 180_000);

    async function onMessage(message) {
      if (message?.type !== 'bridgeSaveResult' || message.blobId !== blobId) return;

      try {
        if (!message.ok) {
          cleanup();
          reject(new Error(message.error || 'Bridge save failed'));
          return;
        }

        if (message.needsSwDownload && message.objectUrl) {
          const downloadId = await startDownload(
            message.objectUrl,
            message.filename || filename,
            saveAs,
          );
          watchAndCleanup(downloadId, blobId);
          cleanup();
          resolve(downloadId);
          return;
        }

        cleanup();
        resolve(message.downloadId);
      } catch (err) {
        cleanup();
        reject(normalizeSaveError(err));
      }
    }

    function cleanup() {
      clearTimeout(timeout);
      browser.runtime.onMessage.removeListener(onMessage);
      if (windowId != null && browser.windows?.remove) {
        // Delay close so blob URL stays alive long enough for downloads to start
        setTimeout(() => {
          browser.windows.remove(windowId).catch(() => {});
        }, 2000);
      }
    }

    browser.runtime.onMessage.addListener(onMessage);
  });
}

/**
 * @param {object} message
 */
function sendOffscreen(message) {
  return browser.runtime.sendMessage(message);
}

async function ensureOffscreenDocument() {
  if (!browser.offscreen?.createDocument) return;

  try {
    if (browser.runtime.getContexts) {
      const existing = await browser.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [browser.runtime.getURL(OFFSCREEN_URL)],
      });
      if (existing?.length) return;
    }
  } catch {
    // try create
  }

  try {
    await browser.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['BLOBS'],
      justification: 'Create blob URLs so finished videos can be saved via downloads API',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/already exists|only one/i.test(msg)) return;
    throw err;
  }
}

function watchAndCleanup(downloadId, blobId) {
  const onChanged = (delta) => {
    if (delta.id !== downloadId) return;
    if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') {
      browser.downloads.onChanged.removeListener(onChanged);
      setTimeout(() => {
        sendOffscreen({ type: 'offscreenRevokeUrl', blobId }).catch(() => {});
        deleteBlob(blobId).catch(() => {});
      }, 60_000);
    }
  };
  if (browser.downloads?.onChanged) {
    browser.downloads.onChanged.addListener(onChanged);
  } else {
    setTimeout(() => {
      sendOffscreen({ type: 'offscreenRevokeUrl', blobId }).catch(() => {});
      deleteBlob(blobId).catch(() => {});
    }, 120_000);
  }
}

function watchAndRevoke(downloadId, revoke) {
  const onChanged = (delta) => {
    if (delta.id !== downloadId) return;
    if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') {
      browser.downloads.onChanged.removeListener(onChanged);
      setTimeout(revoke, 60_000);
    }
  };
  if (browser.downloads?.onChanged) {
    browser.downloads.onChanged.addListener(onChanged);
  } else {
    setTimeout(revoke, 120_000);
  }
}

function normalizeSaveError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  if (/cancel|user/i.test(msg)) return new Error('Save dialog cancelled');
  if (/createObjectURL/i.test(msg)) {
    return new Error(
      'Could not create a download URL. Reload the extension and try again.',
    );
  }
  return err instanceof Error ? err : new Error(msg);
}

export default saveBlobForDownload;
