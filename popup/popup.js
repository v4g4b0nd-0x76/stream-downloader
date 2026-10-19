import { browser } from '../lib/browser.js';
import { MSG } from '../lib/messages.js';

const $ = (sel, root = document) => root.querySelector(sel);

const els = {
  refresh: $('#btn-refresh'),
  watch: $('#btn-watch'),
  clear: $('#btn-clear'),
  cancel: $('#btn-cancel'),
  statusBar: $('#status-bar'),
  statusText: $('#status-text'),
  empty: $('#empty-state'),
  list: $('#stream-list'),
  template: $('#stream-template'),
  downloadPanel: $('#download-panel'),
  downloadPhase: $('#download-phase'),
  downloadPct: $('#download-pct'),
  downloadSpeed: $('#download-speed'),
  progressBar: $('#progress-bar'),
  progressFill: $('#progress-fill'),
  toast: $('#toast'),
};

/** @type {Map<string, any>} */
let streamsByUrl = new Map();
let watching = true;
let downloading = false;
let pollTimer = null;
let toastTimer = null;

function send(type, payload = {}) {
  if (!browser?.runtime?.sendMessage) {
    return Promise.reject(new Error('Extension API unavailable'));
  }
  return browser.runtime.sendMessage({ type, ...payload });
}

function setStatus(text, mode = '') {
  els.statusText.textContent = text;
  els.statusBar.classList.remove('is-scanning', 'is-error');
  if (mode) els.statusBar.classList.add(mode);
}

function showToast(message, isError = false) {
  els.toast.hidden = false;
  els.toast.textContent = message;
  els.toast.classList.toggle('is-error', isError);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 3200);
}

function truncateUrl(url, max = 72) {
  if (!url) return '';
  if (url.length <= max) return url;
  return `${url.slice(0, 34)}…${url.slice(-28)}`;
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m <= 0) return `${s}s`;
  return `${m}m ${s}s`;
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B/s`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${(n / 1024 ** 2).toFixed(1)} MB/s`;
}

function variantOptions(parsed) {
  if (!parsed) return [{ value: '', label: 'Best available' }];
  if (parsed.type === 'master' && parsed.variants?.length) {
    return parsed.variants.map((v) => ({
      value: v.url,
      label: v.label || v.name || v.resolution || `${Math.round((v.bandwidth || 0) / 1000)} kbps`,
    }));
  }
  return [{ value: '', label: 'Single quality' }];
}

function buildBadges(parsed) {
  const badges = [];
  if (!parsed) {
    badges.push({ text: 'Playlist', cls: 'badge-media' });
    return badges;
  }
  badges.push({
    text: parsed.type === 'master' ? 'Master' : 'Media',
    cls: parsed.type === 'master' ? 'badge-master' : 'badge-media',
  });
  if (parsed.segmentFormat && parsed.segmentFormat !== 'unknown') {
    badges.push({
      text: parsed.segmentFormat === 'fmp4' ? 'fMP4' : 'TS',
      cls: 'badge-format',
    });
  }
  if (parsed.isLive || (parsed.type === 'media' && parsed.hasEndlist === false)) {
    badges.push({ text: 'Live', cls: 'badge-live' });
  }
  if (parsed.encrypted) {
    badges.push({ text: 'Encrypted', cls: 'badge-encrypted' });
  }
  return badges;
}

function metaLine(parsed) {
  if (!parsed) return 'Tap download to inspect & save';
  if (parsed.type === 'master') {
    const n = parsed.variants?.length || 0;
    return `${n} qualit${n === 1 ? 'y' : 'ies'} available`;
  }
  const segs = parsed.segments?.length || 0;
  const dur = formatDuration(
    (parsed.segments || []).reduce((sum, s) => sum + (s.duration || 0), 0),
  );
  return [segs ? `${segs} segments` : null, dur].filter(Boolean).join(' · ') || 'Media playlist';
}

function renderStreams() {
  const streams = [...streamsByUrl.values()].sort((a, b) => b.detectedAt - a.detectedAt);
  els.clear.disabled = streams.length === 0 || downloading;

  if (!streams.length) {
    els.empty.hidden = false;
    els.list.hidden = true;
    els.list.innerHTML = '';
    return;
  }

  els.empty.hidden = true;
  els.list.hidden = false;
  els.list.innerHTML = '';

  for (const stream of streams) {
    const node = els.template.content.firstElementChild.cloneNode(true);
    const badgesEl = $('.badges', node);
    const urlEl = $('.stream-url', node);
    const timeEl = $('.stream-time', node);
    const metaEl = $('.stream-meta', node);
    const qualityEl = $('.quality', node);
    const formatEl = $('.format', node);
    const downloadBtn = $('.btn-download', node);
    const errorEl = $('.stream-error', node);

    for (const b of buildBadges(stream.parsed)) {
      const span = document.createElement('span');
      span.className = `badge ${b.cls}`;
      span.textContent = b.text;
      badgesEl.appendChild(span);
    }

    urlEl.textContent = truncateUrl(stream.url);
    urlEl.title = stream.url;
    timeEl.textContent = formatTime(stream.detectedAt);
    timeEl.dateTime = new Date(stream.detectedAt).toISOString();
    metaEl.textContent = metaLine(stream.parsed);

    qualityEl.innerHTML = '';
    for (const opt of variantOptions(stream.parsed)) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      qualityEl.appendChild(o);
    }

    if (stream.parsed?.encrypted) {
      downloadBtn.disabled = true;
      downloadBtn.textContent = 'Encrypted — unsupported';
      errorEl.hidden = false;
      errorEl.textContent = 'AES-encrypted HLS is not supported in this version.';
    }

    if (downloading) {
      downloadBtn.disabled = true;
      qualityEl.disabled = true;
      formatEl.disabled = true;
    }

    downloadBtn.addEventListener('click', () => {
      startDownload(stream, {
        selectedVariantUrl: qualityEl.value || undefined,
        format: formatEl.value || 'auto',
        errorEl,
        downloadBtn,
      });
    });

    els.list.appendChild(node);
  }
}

function setDownloadUi(visible, progress = {}) {
  els.downloadPanel.hidden = !visible;
  if (!visible) return;

  const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
  els.downloadPhase.textContent = progress.message || progress.phase || 'Working…';
  els.downloadPct.textContent = `${Math.round(percent)}%`;
  els.progressFill.style.width = `${percent}%`;
  els.progressBar.setAttribute('aria-valuenow', String(Math.round(percent)));
  els.downloadSpeed.textContent = progress.speedBps ? formatBytes(progress.speedBps) : '';
}

async function startDownload(stream, { selectedVariantUrl, format, errorEl, downloadBtn }) {
  if (downloading) return;
  downloading = true;
  errorEl.hidden = true;
  downloadBtn.disabled = true;
  els.refresh.disabled = true;
  els.clear.disabled = true;
  setDownloadUi(true, { percent: 1, message: 'Preparing…' });
  setStatus('Downloading stream…', 'is-scanning');
  renderStreams();

  try {
    const result = await send(MSG.DOWNLOAD_STREAM, {
      url: stream.url,
      selectedVariantUrl,
      format,
    });

    if (!result?.ok) {
      throw new Error(result?.error || 'Download failed');
    }

    setDownloadUi(true, {
      percent: 100,
      message: `Saved ${result.filename}`,
    });
    showToast(`Saved ${result.filename}`);
    if (result.warnings?.length) {
      setStatus(result.warnings[0]);
    } else {
      setStatus(`Downloaded ${result.filename}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errorEl.hidden = false;
    errorEl.textContent = msg;
    showToast(msg, true);
    setStatus(msg, 'is-error');
    setDownloadUi(false);
  } finally {
    downloading = false;
    els.refresh.disabled = false;
    renderStreams();
    setTimeout(() => {
      if (!downloading) setDownloadUi(false);
    }, 1600);
  }
}

async function refreshStreams() {
  const res = await send(MSG.GET_STREAMS);
  if (!res?.ok) {
    setStatus(res?.error || 'Could not read streams', 'is-error');
    return;
  }

  watching = res.watching !== false;
  updateWatchButton();

  streamsByUrl = new Map((res.streams || []).map((s) => [s.url, s]));
  renderStreams();

  const count = streamsByUrl.size;
  if (count === 0) {
    setStatus(watching ? 'Watching this tab for .m3u8 playlists…' : 'Listening paused');
  } else {
    setStatus(`${count} stream${count === 1 ? '' : 's'} detected`);
  }
}

function updateWatchButton() {
  els.watch.setAttribute('aria-pressed', watching ? 'true' : 'false');
  const label = $('#watch-label');
  if (label) label.textContent = watching ? 'Listening' : 'Paused';
}

async function onRefreshScan() {
  els.refresh.disabled = true;
  setStatus('Refreshing page & listening for m3u8…', 'is-scanning');
  streamsByUrl.clear();
  renderStreams();

  try {
    await send(MSG.START_WATCHING);
    watching = true;
    updateWatchButton();
    const res = await send(MSG.REFRESH_TAB);
    if (!res?.ok) throw new Error(res?.error || 'Refresh failed');

    let tries = 0;
    const wait = setInterval(async () => {
      tries += 1;
      await refreshStreams();
      if (streamsByUrl.size > 0 || tries >= 12) {
        clearInterval(wait);
        els.refresh.disabled = false;
        if (streamsByUrl.size === 0) {
          setStatus('No m3u8 yet — play the video, then scan again');
        }
      }
    }, 1000);
  } catch (err) {
    els.refresh.disabled = false;
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(msg, 'is-error');
    showToast(msg, true);
  }
}

async function toggleWatch() {
  if (watching) {
    await send(MSG.STOP_WATCHING);
    watching = false;
    setStatus('Listening paused');
  } else {
    await send(MSG.START_WATCHING);
    watching = true;
    setStatus('Watching this tab for .m3u8 playlists…');
  }
  updateWatchButton();
}

async function clearList() {
  await send(MSG.CLEAR_STREAMS);
  streamsByUrl.clear();
  renderStreams();
  setStatus('List cleared — still listening');
}

els.refresh.addEventListener('click', onRefreshScan);
els.watch.addEventListener('click', toggleWatch);
els.clear.addEventListener('click', clearList);
els.cancel.addEventListener('click', async () => {
  await send(MSG.CANCEL_DOWNLOAD);
  showToast('Cancelling…');
});

browser.runtime.onMessage.addListener((message) => {
  if (message?.type !== MSG.DOWNLOAD_PROGRESS) return;
  if (!downloading && message.phase !== 'done') return;
  setDownloadUi(true, message);
});

async function init() {
  await send(MSG.START_WATCHING);
  await refreshStreams();
  pollTimer = setInterval(() => {
    if (!downloading) refreshStreams().catch(() => {});
  }, 1500);
}

init().catch((err) => {
  setStatus(err instanceof Error ? err.message : String(err), 'is-error');
});

window.addEventListener('unload', () => {
  if (pollTimer) clearInterval(pollTimer);
});
