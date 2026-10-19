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
 * @property {number} [bytesLoaded]
 * @property {number} [mediaSeconds]  downloaded media duration (seconds)
 * @property {number} [mediaDuration] total media duration when known (seconds)
 * @property {string} [mediaTime]     ffmpeg-style "HH:MM:SS"
 * @property {string} [mediaTimeTotal]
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
  let bytesLoaded = 0;
  let mediaSeconds = 0;
  let mediaDuration = 0;

  /** @type {{ t: number, n: number }[]} */
  const samples = [];
  const WINDOW_MS = 2500;

  function noteBytes(delta) {
    if (delta <= 0) return;
    const now = Date.now();
    bytesLoaded += delta;
    samples.push({ t: now, n: delta });
    while (samples.length && now - samples[0].t > WINDOW_MS) {
      samples.shift();
    }
    // Need at least a small window so a single same-ms sample doesn't explode or go to 0
    const oldest = samples[0].t;
    const newest = samples[samples.length - 1].t;
    const elapsed = Math.max(50, newest - oldest || 50);
    const bytes = samples.reduce((s, x) => s + x.n, 0);
    const instant = (bytes / elapsed) * 1000;
    speedBps = speedBps <= 0 ? instant : speedBps * 0.35 + instant * 0.65;
  }

  function build() {
    const percent =
      total > 0
        ? Math.min(100, Math.round((loaded / total) * 1000) / 10)
        : mediaDuration > 0
          ? Math.min(100, Math.round((mediaSeconds / mediaDuration) * 1000) / 10)
          : 0;
    return {
      phase,
      loaded,
      total,
      percent,
      speedBps: Math.round(speedBps),
      bytesLoaded,
      mediaSeconds,
      mediaDuration,
      mediaTime: formatMediaTime(mediaSeconds),
      mediaTimeTotal: mediaDuration > 0 ? formatMediaTime(mediaDuration) : '',
      message,
    };
  }

  function emit(partial = {}) {
    if (partial.phase != null) phase = partial.phase;
    if (partial.message != null) message = partial.message;
    if (partial.loaded != null) loaded = partial.loaded;
    if (partial.total != null) total = partial.total;
    if (partial.mediaSeconds != null) mediaSeconds = Math.max(0, partial.mediaSeconds);
    if (partial.mediaDuration != null) mediaDuration = Math.max(0, partial.mediaDuration);
    if (typeof onProgress === 'function') {
      const state = build();
      onProgress({
        ...state,
        ...partial,
        phase,
        loaded,
        total,
        message,
        mediaSeconds: state.mediaSeconds,
        mediaDuration: state.mediaDuration,
        mediaTime: state.mediaTime,
        mediaTimeTotal: state.mediaTimeTotal,
        speedBps:
          partial.speedBps != null ? partial.speedBps : state.speedBps,
        bytesLoaded:
          partial.bytesLoaded != null ? partial.bytesLoaded : state.bytesLoaded,
      });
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
    /** Absolute media seconds downloaded so far (sum of segment durations). */
    setMediaSeconds(sec) {
      mediaSeconds = Math.max(0, Number(sec) || 0);
      emit();
    },
    addMediaSeconds(sec) {
      mediaSeconds += Math.max(0, Number(sec) || 0);
      emit();
    },
    /** Total VOD duration when known. */
    setMediaDuration(sec) {
      mediaDuration = Math.max(0, Number(sec) || 0);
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
 * ffmpeg-style media timestamp: HH:MM:SS or HH:MM:SS.xx
 * @param {number} seconds
 * @param {{ ms?: boolean }} [opts]
 * @returns {string}
 */
export function formatMediaTime(seconds, opts = {}) {
  let s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) s = 0;
  // Round to centiseconds first to avoid 23.3999 → 23.39
  const centiTotal = Math.round(s * 100);
  const h = Math.floor(centiTotal / 360000);
  const m = Math.floor((centiTotal % 360000) / 6000);
  const whole = Math.floor((centiTotal % 6000) / 100);
  const centi = centiTotal % 100;
  const base = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}`;
  if (!opts.ms) return base;
  return `${base}.${String(centi).padStart(2, '0')}`;
}

/**
 * Build an ffmpeg-like time progress label.
 * @param {number} downloadedSec
 * @param {number} [totalSec]
 * @returns {string}
 */
export function formatTimeProgress(downloadedSec, totalSec) {
  const cur = formatMediaTime(downloadedSec, { ms: true });
  if (Number.isFinite(totalSec) && totalSec > 0) {
    return `time=${cur} / ${formatMediaTime(totalSec)}`;
  }
  return `time=${cur}`;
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
