/**
 * Temporary IndexedDB blob store — service workers cannot use URL.createObjectURL,
 * so we park large finished videos here and let an offscreen/page create the object URL.
 */

const DB_NAME = 'stream-save-blobs';
const DB_VERSION = 1;
const STORE = 'blobs';

/**
 * @returns {Promise<IDBDatabase>}
 */
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
  });
}

/**
 * @param {string} id
 * @param {Blob} blob
 * @param {string} filename
 * @param {string} [mimeType]
 */
export async function putBlob(id, blob, filename, mimeType) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    tx.objectStore(STORE).put({
      id,
      blob,
      filename,
      mimeType: mimeType || blob.type || 'application/octet-stream',
      createdAt: Date.now(),
    });
  });
}

/**
 * @param {string} id
 * @returns {Promise<{ id: string, blob: Blob, filename: string, mimeType: string }|null>}
 */
export async function getBlob(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
  });
}

/**
 * @param {string} id
 */
export async function deleteBlob(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
    tx.objectStore(STORE).delete(id);
  });
}

export function newBlobId() {
  return `blob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export default { putBlob, getBlob, deleteBlob, newBlobId };
