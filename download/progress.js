/**
 * Progress helpers for HLS downloads.
 * Tracks loaded/total (often segment counts), percent, and smoothed speed from bytes.
 */

/**
 * @typedef {object} ProgressUpdate
 * @property {string} phase
 * @property {number} loaded
 * @property {number} total
 * @property {number} percent
 * @property {number} speedBps
 * @property {string} [message]
 */

/**
 * Create a progress reporter with speed estimation.
 * @param {(update: ProgressUpdate) => void} [onProgress]
 */
export function createProgressTracker(onProgress) {
  let phase = 'idle';
  let loaded = 0;
  let total = 0;
  let message = '';
  let speedBps = 0;

  /** @type {{ t: number, n: number }[]} */
  const samples = [];
  const WINDOW_MS = 2000;

  function noteBytes(delta) {
    if (delta <= 0) return;
    const now = Date.now();
    samples.push({ t: now, n: delta });
    while (samples.length && now - samples[0].t > WINDOW_MS) {
      samples.shift();
    }
    const elapsed = samples.length ? Math.max(1, now - samples[0].t) : 1;
    const bytes = samples.reduce((s, x) => s + x.n, 0);
    const instant = (bytes / elapsed) * 1000;
    speedBps = speedBps === 0 ? instant : speedBps * 0.3 + instant * 0.7;
  }

  function build() {
    const percent =
      total > 0 ? Math.min(100, Math.round((loaded / total) * 1000) / 10) : 0;
    return {
      phase,
      loaded,
      total,
      percent,
      speedBps: Math.round(speedBps),
      message,
    };
  }

  function emit(partial = {}) {
    if (partial.phase != null) phase = partial.phase;
    if (partial.message != null) message = partial.message;
    if (partial.loaded != null) loaded = partial.loaded;
    if (partial.total != null) total = partial.total;
    if (typeof onProgress === 'function') {
      onProgress({ ...build(), ...partial, phase, loaded, total, message });
    }
  }

  return {
    setPhase(nextPhase, nextMessage) {
      phase = nextPhase;
      if (nextMessage != null) message = nextMessage;
      emit();
    },
    setTotal(n) {
      total = Math.max(0, n);
      emit();
    },
    addLoaded(n) {
      loaded += Math.max(0, n);
      emit();
    },
    setLoaded(n) {
      loaded = Math.max(0, n);
      emit();
    },
    /**
     * Feed raw download bytes into the speed estimator without changing
     * loaded/total (useful when percent is segment-based).
     * @param {number} bytes
     */
    observeBytes(bytes) {
      noteBytes(Math.max(0, bytes));
      emit();
    },
    report(partial) {
      emit(partial || {});
    },
    getState() {
      return build();
    },
  };
}

/**
 * @param {number} n
 * @returns {string}
 */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/**
 * @param {number} bps
 * @returns {string}
 */
export function formatSpeed(bps) {
  return `${formatBytes(bps)}/s`;
}

/**
 * @param {number} loaded
 * @param {number} total
 * @param {number} speedBps
 * @returns {number|null}
 */
export function etaSeconds(loaded, total, speedBps) {
  if (!total || !speedBps || loaded >= total) return null;
  return Math.ceil((total - loaded) / speedBps);
}

export default createProgressTracker;
