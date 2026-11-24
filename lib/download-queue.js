/**
 * Pure helpers for download queue + history (no browser APIs).
 */

export const HISTORY_KEY = 'downloadHistory';
export const HISTORY_CAP = 50;

export const JobStatus = Object.freeze({
  QUEUED: 'queued',
  DOWNLOADING: 'downloading',
  DECRYPTING: 'decrypting',
  SAVING: 'saving',
  DONE: 'done',
  ERROR: 'error',
  CANCELLED: 'cancelled',
});

const ACTIVE = new Set([
  JobStatus.QUEUED,
  JobStatus.DOWNLOADING,
  JobStatus.DECRYPTING,
  JobStatus.SAVING,
]);

const TERMINAL = new Set([JobStatus.DONE, JobStatus.ERROR, JobStatus.CANCELLED]);

/**
 * @param {Partial<{
 *   id: string,
 *   url: string,
 *   filename: string,
 *   format: string,
 *   kind: string,
 *   status: string,
 *   percent: number,
 *   bytes: number,
 *   error: string|null,
 *   startedAt: number|null,
 *   finishedAt: number|null,
 *   selectedVariantUrl: string|undefined,
 *   message: string,
 * }>} partial
 */
export function createQueueJob(partial = {}) {
  const id =
    partial.id ||
    `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    url: partial.url || '',
    pageUrl: partial.pageUrl || '',
    title: partial.title || '',
    filename: partial.filename || '',
    format: partial.format || 'auto',
    kind: partial.kind || 'hls',
    status: partial.status || JobStatus.QUEUED,
    percent: Number.isFinite(partial.percent) ? partial.percent : 0,
    bytes: Number.isFinite(partial.bytes) ? partial.bytes : 0,
    speedBps: Number.isFinite(partial.speedBps) ? partial.speedBps : 0,
    mediaSeconds: Number.isFinite(partial.mediaSeconds) ? partial.mediaSeconds : 0,
    mediaDuration: Number.isFinite(partial.mediaDuration) ? partial.mediaDuration : 0,
    mediaTime: partial.mediaTime || '',
    mediaTimeTotal: partial.mediaTimeTotal || '',
    error: partial.error ?? null,
    startedAt: partial.startedAt ?? null,
    finishedAt: partial.finishedAt ?? null,
    selectedVariantUrl: partial.selectedVariantUrl,
    spotifyType: partial.spotifyType || '',
    spotifyId: partial.spotifyId || '',
    coverUrl: partial.coverUrl || '',
    description: partial.description || '',
    itemIndex: Number.isFinite(partial.itemIndex) ? partial.itemIndex : 0,
    itemCount: Number.isFinite(partial.itemCount) ? partial.itemCount : 0,
    trackCount: Number.isFinite(partial.trackCount) ? partial.trackCount : 0,
    chapterTitle: partial.chapterTitle || '',
    sectionStart: Number.isFinite(partial.sectionStart) ? partial.sectionStart : null,
    sectionEnd: Number.isFinite(partial.sectionEnd) ? partial.sectionEnd : null,
    chapterIndex: Number.isFinite(partial.chapterIndex) ? partial.chapterIndex : 0,
    message: partial.message || '',
    /** Thought-chain style progress lines (newest last). */
    trace: Array.isArray(partial.trace) ? [...partial.trace] : [],
  };
}

/**
 * Append a progress line to the thought-chain (dim log).
 * Dedupes identical lines; collapses segment counters in-place.
 * @param {string[]} [trace]
 * @param {string} line
 * @param {{ cap?: number }} [opts]
 * @returns {string[]}
 */
export function appendTrace(trace, line, opts = {}) {
  const cap = opts.cap ?? 16;
  const text = String(line || '').trim();
  const list = Array.isArray(trace) ? [...trace] : [];
  if (!text) return list;
  if (list[list.length - 1] === text) return list;

  const counterRe = /^(Downloaded|Decrypted|Fetching|Saved)\b/i;
  const last = list[list.length - 1] || '';
  if (
    counterRe.test(text) &&
    counterRe.test(last) &&
    text.replace(/\d+/g, '#') === last.replace(/\d+/g, '#')
  ) {
    list[list.length - 1] = text;
    return list;
  }

  list.push(text);
  if (list.length > cap) return list.slice(-cap);
  return list;
}

export function isActiveStatus(status) {
  return ACTIVE.has(status);
}

export function isTerminalStatus(status) {
  return TERMINAL.has(status);
}

/**
 * Map downloader progress phase → queue status.
 * @param {string} [phase]
 */
export function statusFromPhase(phase) {
  switch (phase) {
    case 'decrypt':
    case 'decrypting':
      return JobStatus.DECRYPTING;
    case 'mux':
    case 'save':
    case 'saving':
      return JobStatus.SAVING;
    case 'done':
      return JobStatus.DONE;
    case 'error':
      return JobStatus.ERROR;
    case 'inspect':
    case 'download':
    case 'fetch':
    default:
      return JobStatus.DOWNLOADING;
  }
}

/**
 * Append a finished job to history, newest first, capped.
 * @param {object[]} history
 * @param {object} entry
 * @param {number} [cap]
 */
export function appendHistory(history, entry, cap = HISTORY_CAP) {
  const list = Array.isArray(history) ? [...history] : [];
  const record = {
    id: entry.id,
    url: entry.url || '',
    filename: entry.filename || '',
    format: entry.format || 'auto',
    bytes: Number.isFinite(entry.bytes) ? entry.bytes : 0,
    status: entry.status || JobStatus.DONE,
    error: entry.error ?? null,
    startedAt: entry.startedAt ?? null,
    finishedAt: entry.finishedAt ?? Date.now(),
    kind: entry.kind || 'hls',
  };
  list.unshift(record);
  return list.slice(0, Math.max(0, cap));
}

/**
 * Remove done/error/cancelled jobs from the live queue.
 * @param {object[]} queue
 */
export function clearCompletedJobs(queue) {
  return (Array.isArray(queue) ? queue : []).filter((j) => isActiveStatus(j.status));
}

/**
 * Cancel a job by id. Returns { queue, cancelled }.
 * Active in-progress jobs are marked cancelled (caller aborts fetch).
 * @param {object[]} queue
 * @param {string} id
 */
export function cancelJob(queue, id) {
  let cancelled = false;
  const next = (Array.isArray(queue) ? queue : []).map((job) => {
    if (job.id !== id) return job;
    if (job.status === JobStatus.QUEUED || isActiveStatus(job.status)) {
      cancelled = true;
      return {
        ...job,
        status: JobStatus.CANCELLED,
        finishedAt: Date.now(),
        message: 'Cancelled',
        error: null,
      };
    }
    return job;
  });
  return { queue: next, cancelled };
}

/**
 * Pick the next queued job (FIFO).
 * @param {object[]} queue
 */
export function nextQueuedJob(queue) {
  return (Array.isArray(queue) ? queue : []).find((j) => j.status === JobStatus.QUEUED) || null;
}

/**
 * Count how many jobs are currently downloading/decrypting/saving.
 * @param {object[]} queue
 */
export function countRunningJobs(queue) {
  return (Array.isArray(queue) ? queue : []).filter(
    (j) =>
      j.status === JobStatus.DOWNLOADING ||
      j.status === JobStatus.DECRYPTING ||
      j.status === JobStatus.SAVING,
  ).length;
}

/**
 * Whether the number of currently running jobs has reached the limit (default 1).
 * @param {object[]} queue
 * @param {number} [limit=1]
 */
export function hasRunningJob(queue, limit = 1) {
  return countRunningJobs(queue) >= limit;
}

/**
 * Public snapshot for popup (strip non-serializable fields).
 * @param {object[]} queue
 */
export function serializeQueue(queue) {
  return (Array.isArray(queue) ? queue : []).map((j) => ({
    id: j.id,
    url: j.url,
    filename: j.filename,
    format: j.format,
    kind: j.kind,
    status: j.status,
    percent: j.percent,
    bytes: j.bytes,
    speedBps: j.speedBps || 0,
    mediaSeconds: j.mediaSeconds || 0,
    mediaDuration: j.mediaDuration || 0,
    mediaTime: j.mediaTime || '',
    mediaTimeTotal: j.mediaTimeTotal || '',
    spotifyType: j.spotifyType || '',
    spotifyId: j.spotifyId || '',
    coverUrl: j.coverUrl || '',
    description: j.description || '',
    itemIndex: j.itemIndex || 0,
    itemCount: j.itemCount || 0,
    trackCount: j.trackCount || 0,
    chapterTitle: j.chapterTitle || '',
    sectionStart: Number.isFinite(j.sectionStart) ? j.sectionStart : null,
    sectionEnd: Number.isFinite(j.sectionEnd) ? j.sectionEnd : null,
    chapterIndex: j.chapterIndex || 0,
    error: j.error,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    message: j.message,
    trace: Array.isArray(j.trace) ? j.trace.slice(-16) : [],
  }));
}

/**
 * Validate a background download/enqueue response for the popup.
 * Enqueue replies must not be treated as "file saved".
 * Completed replies require a real filename string.
 *
 * @param {any} result
 * @returns {{ kind: 'queued', jobId: string } | { kind: 'saved', filename: string, result: any }}
 */
export function interpretDownloadResponse(result) {
  if (!result || result.ok === false) {
    throw new Error(result?.error || 'Download failed');
  }
  if (result.queued === true || (result.jobId && !result.filename && result.downloadId == null)) {
    if (!result.jobId) throw new Error('Enqueue succeeded without a job id');
    return { kind: 'queued', jobId: String(result.jobId) };
  }
  const filename = typeof result.filename === 'string' ? result.filename.trim() : '';
  if (!filename) {
    throw new Error('Download finished without a filename');
  }
  if (result.downloadId == null && result.queued !== true) {
    // Allow tests / sync paths that omit downloadId only when filename is present
    // and explicitly marked complete — still require filename above.
  }
  return { kind: 'saved', filename, result };
}

/**
 * Whether a toast/status may claim a file was saved.
 * @param {any} result
 */
export function canAnnounceSaved(result) {
  try {
    const interpreted = interpretDownloadResponse(result);
    return interpreted.kind === 'saved';
  } catch {
    return false;
  }
}

export default {
  HISTORY_KEY,
  HISTORY_CAP,
  JobStatus,
  createQueueJob,
  appendTrace,
  isActiveStatus,
  isTerminalStatus,
  statusFromPhase,
  appendHistory,
  clearCompletedJobs,
  cancelJob,
  nextQueuedJob,
  hasRunningJob,
  countRunningJobs,
  serializeQueue,
  interpretDownloadResponse,
  canAnnounceSaved,
};
