import { browser } from '../lib/browser.js';
import { MSG } from '../lib/messages.js';
import {
  interpretDownloadResponse,
  isActiveStatus,
  JobStatus,
} from '../lib/download-queue.js';

const $ = (sel, root = document) => root.querySelector(sel);

function el(id) {
  return document.getElementById(id);
}

function on(node, event, handler) {
  if (node) node.addEventListener(event, handler);
}

function setText(node, text) {
  if (node) node.textContent = text ?? '';
}

function setDisabled(node, disabled) {
  if (node) node.disabled = !!disabled;
}

const els = {
  scan: el('btn-scan'),
  refresh: el('btn-refresh'),
  watch: el('btn-watch'),
  clear: el('btn-clear'),
  optionsBtn: el('btn-options'),
  optionsPanel: el('options-panel'),
  saveOptions: el('btn-save-options'),
  testProxy: el('btn-test-proxy'),
  optionsStatus: el('options-status'),
  statusBar: el('status-bar'),
  statusText: el('status-text'),
  empty: el('empty-state'),
  list: el('stream-list'),
  template: el('stream-template'),
  toast: el('toast'),
  footerNote: el('footer-note'),
  concurrency: el('opt-concurrency'),
  concurrencyVal: el('concurrency-val'),
  retries: el('opt-retries'),
  retriesVal: el('retries-val'),
  format: el('opt-format'),
  maxLive: el('opt-max-live'),
  filename: el('opt-filename'),
  saveAs: el('opt-save-as'),
  highest: el('opt-highest'),
  smart: el('opt-smart'),
  dom: el('opt-dom'),
  proxyEnabled: el('opt-proxy-enabled'),
  proxyScheme: el('opt-proxy-scheme'),
  proxyHost: el('opt-proxy-host'),
  proxyPort: el('opt-proxy-port'),
  proxyUser: el('opt-proxy-user'),
  proxyPass: el('opt-proxy-pass'),
  proxyBypass: el('opt-proxy-bypass'),
  proxyDns: el('opt-proxy-dns'),
  queueCount: el('queue-count'),
  queueEmpty: el('queue-empty'),
  queueList: el('queue-list'),
  historyEmpty: el('history-empty'),
  historyList: el('history-list'),
  clearCompleted: el('btn-clear-completed'),
  clearHistory: el('btn-clear-history'),
};

/** @type {Map<string, any>} */
let streamsByUrl = new Map();
/** @type {any[]} */
let queueJobs = [];
/** @type {any[]} */
let historyJobs = [];
/** @type {any} */
let settings = null;
let watching = true;
let activeTab = 'streams';
let lastStatusText = '';
let lastRenderKey = '';
let toastTimer = null;
const uiChoices = new Map();

function send(type, payload = {}) {
  if (!browser?.runtime?.sendMessage) {
    return Promise.reject(new Error('Extension API unavailable'));
  }
  return browser.runtime.sendMessage({ type, ...payload });
}

function setStatus(text, mode = '') {
  const next = text || '';
  if (next === lastStatusText && !mode) {
    // still allow mode updates
  }
  lastStatusText = next;
  setText(els.statusText, next);
  if (!els.statusBar) return;
  els.statusBar.classList.remove('is-scanning', 'is-error');
  if (mode) els.statusBar.classList.add(mode);
}

function showToast(message, isError = false) {
  if (!els.toast || !message) return;
  els.toast.hidden = false;
  els.toast.textContent = String(message);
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
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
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

function formatSize(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function formatSpeed(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return null;
  return `${formatSize(bps)}/s`;
}

/** ffmpeg-style HH:MM:SS(.xx) */
function formatJobMediaTime(downloadedSec, totalSec) {
  const fmt = (sec, ms = false) => {
    let s = Number(sec) || 0;
    if (s < 0) s = 0;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const whole = Math.floor(s % 60);
    const base = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}`;
    if (!ms) return base;
    return `${base}.${String(Math.floor((s - Math.floor(s)) * 100)).padStart(2, '0')}`;
  };
  if (jobHasTotal(totalSec)) {
    return `time=${fmt(downloadedSec, true)} / ${fmt(totalSec)}`;
  }
  return `time=${fmt(downloadedSec, true)}`;
}

function jobHasTotal(totalSec) {
  return Number.isFinite(totalSec) && totalSec > 0;
}

function switchTab(name) {
  activeTab = name;
  document.querySelectorAll('.tab').forEach((btn) => {
    const onTab = btn.dataset.tab === name;
    btn.classList.toggle('is-active', onTab);
    btn.setAttribute('aria-selected', onTab ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== name;
  });
  if (els.clear) {
    els.clear.hidden = name !== 'streams';
  }
}

function variantOptions(parsed) {
  if (!parsed) return [{ value: '', label: 'Best available' }];
  if (parsed.type === 'master' && parsed.variants?.length) {
    return parsed.variants.map((v) => ({
      value: v.url,
      label:
        v.label ||
        v.name ||
        v.resolution ||
        `${Math.round((v.bandwidth || 0) / 1000)} kbps`,
    }));
  }
  return [{ value: '', label: 'Single quality' }];
}

function buildBadges(stream) {
  const badges = [];
  const kind = stream.kind || (stream.parsed ? 'hls' : 'unknown');

  if (kind === 'hls') {
    badges.push({
      text: stream.parsed?.type === 'master' ? 'HLS Master' : stream.label || 'HLS',
      cls: 'badge-master',
    });
  } else if (kind === 'progressive') {
    badges.push({ text: stream.label || 'Video', cls: 'badge-media' });
  } else if (kind === 'dash') {
    badges.push({ text: 'DASH', cls: 'badge-live' });
  } else {
    badges.push({ text: stream.label || 'Media', cls: 'badge-format' });
  }

  if (stream.parsed?.segmentFormat && stream.parsed.segmentFormat !== 'unknown') {
    badges.push({
      text: stream.parsed.segmentFormat === 'fmp4' ? 'fMP4' : 'TS',
      cls: 'badge-format',
    });
  }
  if (
    stream.parsed?.isLive ||
    (stream.parsed?.type === 'media' && stream.parsed?.hasEndlist === false)
  ) {
    badges.push({ text: 'Live', cls: 'badge-live' });
  }
  if (stream.parsed?.encrypted) {
    const aes =
      stream.parsed.supportsAes128 || stream.parsed.encryptionMethod === 'AES-128';
    badges.push({
      text: aes ? 'AES-128' : 'Encrypted',
      cls: aes ? 'badge-format' : 'badge-encrypted',
    });
  }
  if (stream.source === 'dom') {
    badges.push({ text: 'DOM', cls: 'badge-format' });
  }
  return badges;
}

function metaLine(stream) {
  const parsed = stream.parsed;
  if (stream.kind === 'progressive') {
    return (
      [formatSize(stream.contentLength), stream.contentType, stream.reason]
        .filter(Boolean)
        .join(' · ') || 'Direct video file'
    );
  }
  if (stream.kind === 'dash') return 'DASH detected — download not supported yet';
  if (!parsed) return stream.reason || 'Tap download to save';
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

function streamsFingerprint(streams) {
  return streams
    .map((s) =>
      [
        s.url,
        s.kind,
        s.label,
        s.parsed?.type,
        s.parsed?.encrypted,
        s.parsed?.supportsAes128,
        s.parsed?.variants?.length || 0,
        s.parsed?.segments?.length || 0,
        s.downloadable,
      ].join(':'),
    )
    .join('|');
}

function renderStreams(force = false) {
  if (!els.list || !els.template) return;
  const streams = [...streamsByUrl.values()];
  setDisabled(els.clear, streams.length === 0);

  const key = streamsFingerprint(streams);
  if (!force && key === lastRenderKey) return;
  lastRenderKey = key;

  els.list.querySelectorAll('.stream-card').forEach((card) => {
    const url = $('.stream-url', card)?.title;
    if (!url) return;
    uiChoices.set(url, {
      quality: $('.quality', card)?.value,
      format: $('.format', card)?.value,
    });
  });

  if (!streams.length) {
    if (els.empty) els.empty.hidden = false;
    els.list.hidden = true;
    els.list.innerHTML = '';
    return;
  }

  if (els.empty) els.empty.hidden = true;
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
    const controls = $('.stream-controls', node);
    const downloadBtn = $('.btn-download', node);
    const errorEl = $('.stream-error', node);
    const saved = uiChoices.get(stream.url) || {};

    for (const b of buildBadges(stream)) {
      const span = document.createElement('span');
      span.className = `badge ${b.cls}`;
      span.textContent = b.text;
      badgesEl?.appendChild(span);
    }

    if (urlEl) {
      urlEl.textContent = truncateUrl(stream.url);
      urlEl.title = stream.url;
    }
    if (timeEl) {
      timeEl.textContent = formatTime(stream.detectedAt);
      if (stream.detectedAt) timeEl.dateTime = new Date(stream.detectedAt).toISOString();
    }
    setText(metaEl, metaLine(stream));

    const isHls = stream.kind === 'hls' || !!stream.parsed;
    const isProgressive = stream.kind === 'progressive';
    const isDash = stream.kind === 'dash';
    const aesOk =
      !stream.parsed?.encrypted ||
      stream.parsed.supportsAes128 ||
      stream.parsed.encryptionMethod === 'AES-128';
    const unsupportedCrypto = stream.parsed?.encrypted && !aesOk;

    if (isProgressive || isDash) {
      if (controls) controls.hidden = true;
    } else if (qualityEl && formatEl) {
      qualityEl.innerHTML = '';
      for (const opt of variantOptions(stream.parsed)) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        qualityEl.appendChild(o);
      }
      if (saved.quality) qualityEl.value = saved.quality;
      formatEl.value = saved.format || settings?.defaultFormat || 'auto';
    }

    if (downloadBtn) {
      if (unsupportedCrypto || stream.downloadable === false || isDash) {
        downloadBtn.disabled = true;
        downloadBtn.textContent = isDash
          ? 'DASH unsupported'
          : unsupportedCrypto
            ? 'DRM / SAMPLE-AES'
            : 'Unavailable';
        if (unsupportedCrypto && errorEl) {
          errorEl.hidden = false;
          errorEl.textContent =
            'Only AES-128 can be decrypted here. SAMPLE-AES / DRM need other tools.';
        }
      }

      downloadBtn.addEventListener('click', () => {
        enqueueDownload(stream, {
          selectedVariantUrl: isHls ? qualityEl?.value || undefined : undefined,
          format: isHls ? formatEl?.value || 'auto' : 'auto',
          errorEl,
          downloadBtn,
        });
      });
    }

    els.list.appendChild(node);
  }
}

function statusLabel(status) {
  switch (status) {
    case JobStatus.QUEUED:
      return 'Queued';
    case JobStatus.DOWNLOADING:
      return 'Downloading';
    case JobStatus.DECRYPTING:
      return 'Decrypting';
    case JobStatus.SAVING:
      return 'Saving';
    case JobStatus.DONE:
      return 'Done';
    case JobStatus.ERROR:
      return 'Error';
    case JobStatus.CANCELLED:
      return 'Cancelled';
    default:
      return status || 'Unknown';
  }
}

function renderJobCard(job, { showCancel = false } = {}) {
  const li = document.createElement('li');
  li.className = `job-card status-${job.status || 'unknown'}`;
  li.dataset.jobId = job.id || '';

  const title = job.filename || truncateUrl(job.url) || 'Video';
  const pct = Math.max(0, Math.min(100, Number(job.percent) || 0));
  const speed = isActiveStatus(job.status) ? formatSpeed(job.speedBps) : null;
  const timeLabel =
    job.mediaTime ||
    (job.mediaSeconds > 0
      ? formatJobMediaTime(job.mediaSeconds, job.mediaDuration)
      : '');
  const metaBits = [
    statusLabel(job.status),
    timeLabel,
    formatSize(job.bytes),
    speed,
    job.error,
  ]
    .filter(Boolean)
    .join(' · ');

  li.innerHTML = `
    <div class="job-top">
      <strong class="job-title"></strong>
      <span class="job-pct"></span>
    </div>
    <p class="job-time"></p>
    <p class="job-meta"></p>
    <div class="job-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100">
      <div class="job-progress-fill"></div>
    </div>
    <ol class="job-trace" aria-label="Download steps"></ol>
    <div class="job-actions"></div>
  `;

  setText($('.job-title', li), title);
  const titleEl = $('.job-title', li);
  if (titleEl) titleEl.title = job.url || title;
  const pctLabel = isActiveStatus(job.status)
    ? `${Math.round(pct)}%${speed ? ` · ${speed}` : ''}`
    : '';
  setText($('.job-pct', li), pctLabel);
  const timeEl = $('.job-time', li);
  if (timeEl) {
    if (timeLabel) {
      timeEl.hidden = false;
      timeEl.textContent = timeLabel.startsWith('time=')
        ? timeLabel
        : `time=${timeLabel}`;
    } else {
      timeEl.hidden = true;
    }
  }
  setText($('.job-meta', li), metaBits);

  const fill = $('.job-progress-fill', li);
  if (fill) fill.style.width = `${pct}%`;
  const bar = $('.job-progress', li);
  if (bar) {
    bar.hidden = !isActiveStatus(job.status) && job.status !== JobStatus.DONE;
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  const traceEl = $('.job-trace', li);
  const lines = Array.isArray(job.trace) ? [...job.trace] : [];
  if (traceEl) {
    if (!lines.length && job.message) {
      lines.push(job.message);
    }
    if (!lines.length) {
      traceEl.hidden = true;
    } else {
      traceEl.hidden = false;
      const visible = lines.slice(-8);
      visible.forEach((line, i) => {
        const item = document.createElement('li');
        item.className = 'job-trace-line';
        // Older steps more faded; newest brightest (still dim overall)
        const age = visible.length <= 1 ? 1 : i / (visible.length - 1);
        item.style.opacity = String(0.28 + age * 0.42);
        item.textContent = line;
        traceEl.appendChild(item);
      });
    }
  }

  const actions = $('.job-actions', li);
  if (showCancel && isActiveStatus(job.status) && actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-tiny';
    btn.textContent = 'Cancel';
    btn.addEventListener('click', async () => {
      try {
        await send(MSG.CANCEL_DOWNLOAD, { jobId: job.id });
        showToast('Cancelling…');
        await refreshQueue();
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    });
    actions.appendChild(btn);
  }

  return li;
}

function renderQueue() {
  const active = queueJobs.filter((j) => isActiveStatus(j.status));
  const count = active.length;
  if (els.queueCount) {
    els.queueCount.hidden = count === 0;
    els.queueCount.textContent = String(count);
  }
  setDisabled(els.clearCompleted, !queueJobs.some((j) => !isActiveStatus(j.status)));

  if (!els.queueList) return;
  if (!queueJobs.length) {
    if (els.queueEmpty) els.queueEmpty.hidden = false;
    els.queueList.hidden = true;
    els.queueList.innerHTML = '';
    return;
  }
  if (els.queueEmpty) els.queueEmpty.hidden = true;
  els.queueList.hidden = false;
  els.queueList.innerHTML = '';
  for (const job of queueJobs) {
    els.queueList.appendChild(renderJobCard(job, { showCancel: true }));
  }
}

function renderHistory() {
  setDisabled(els.clearHistory, historyJobs.length === 0);
  if (!els.historyList) return;
  if (!historyJobs.length) {
    if (els.historyEmpty) els.historyEmpty.hidden = false;
    els.historyList.hidden = true;
    els.historyList.innerHTML = '';
    return;
  }
  if (els.historyEmpty) els.historyEmpty.hidden = true;
  els.historyList.hidden = false;
  els.historyList.innerHTML = '';
  for (const job of historyJobs) {
    els.historyList.appendChild(renderJobCard(job));
  }
}

async function refreshQueue() {
  try {
    const res = await send(MSG.GET_QUEUE);
    if (res?.ok) {
      queueJobs = Array.isArray(res.queue) ? res.queue : [];
      renderQueue();
    }
  } catch {
    // ignore — popup may open before SW is ready
  }
}

async function refreshHistory() {
  try {
    const res = await send(MSG.GET_HISTORY);
    if (res?.ok) {
      historyJobs = Array.isArray(res.history) ? res.history : [];
      renderHistory();
    }
  } catch {
    // ignore
  }
}

async function enqueueDownload(stream, { selectedVariantUrl, format, errorEl, downloadBtn }) {
  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }
  setDisabled(downloadBtn, true);

  try {
    const result = await send(MSG.ENQUEUE_DOWNLOAD, {
      url: stream.url,
      selectedVariantUrl,
      format,
      kind: stream.kind || (stream.parsed ? 'hls' : 'hls'),
    });

    const interpreted = interpretDownloadResponse(result);

    if (interpreted.kind === 'queued') {
      showToast('Added to Queue — downloading full video…');
      setStatus('Download queued — open the Queue tab for progress', 'is-scanning');
      switchTab('queue');
      if (result.queue) {
        queueJobs = result.queue;
        renderQueue();
      } else {
        await refreshQueue();
      }
      return;
    }

    // Immediate save path (progressive / sync) — only if filename is real
    showToast(`Saved ${interpreted.filename}`);
    setStatus(`Downloaded ${interpreted.filename}`);
    switchTab('history');
    await refreshHistory();
    await refreshQueue();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent = msg;
    }
    showToast(msg, true);
    setStatus(msg, 'is-error');
  } finally {
    setDisabled(downloadBtn, false);
  }
}

function fillOptionsForm(s) {
  if (!s) return;
  settings = s;
  if (els.concurrency) els.concurrency.value = String(s.concurrency);
  setText(els.concurrencyVal, String(s.concurrency));
  if (els.retries) els.retries.value = String(s.retries);
  setText(els.retriesVal, String(s.retries));
  if (els.format) els.format.value = s.defaultFormat;
  if (els.maxLive) els.maxLive.value = String(s.maxLiveSeconds ?? 3600);
  if (els.filename) els.filename.value = s.filenameTemplate;
  if (els.saveAs) els.saveAs.checked = !!s.saveAs;
  if (els.highest) els.highest.checked = !!s.preferHighestQuality;
  if (els.smart) els.smart.checked = !!s.smartDetection;
  if (els.dom) els.dom.checked = !!s.scanDom;
  if (els.proxyEnabled) els.proxyEnabled.checked = !!s.proxy?.enabled;
  if (els.proxyScheme) els.proxyScheme.value = s.proxy?.scheme || 'socks5';
  if (els.proxyHost) els.proxyHost.value = s.proxy?.host || '';
  if (els.proxyPort) els.proxyPort.value = String(s.proxy?.port || 1080);
  if (els.proxyUser) els.proxyUser.value = s.proxy?.username || '';
  if (els.proxyPass) els.proxyPass.value = s.proxy?.password || '';
  if (els.proxyBypass) els.proxyBypass.value = s.proxy?.bypassList || '';
  if (els.proxyDns) els.proxyDns.checked = s.proxy?.proxyDns !== false;
  updateFooter(s);
}

function readOptionsForm() {
  return {
    concurrency: Number(els.concurrency?.value || 6),
    retries: Number(els.retries?.value || 3),
    defaultFormat: els.format?.value || 'auto',
    maxLiveSeconds: Number(els.maxLive?.value || 3600),
    filenameTemplate: (els.filename?.value || '').trim() || '{title}',
    saveAs: !!els.saveAs?.checked,
    preferHighestQuality: !!els.highest?.checked,
    smartDetection: !!els.smart?.checked,
    scanDom: !!els.dom?.checked,
    proxy: {
      enabled: !!els.proxyEnabled?.checked,
      scheme: els.proxyScheme?.value || 'socks5',
      host: (els.proxyHost?.value || '').trim(),
      port: Number(els.proxyPort?.value || 1080),
      username: els.proxyUser?.value || '',
      password: els.proxyPass?.value || '',
      bypassList: els.proxyBypass?.value || '',
      proxyDns: !!els.proxyDns?.checked,
    },
  };
}

function updateFooter(s) {
  const bits = ['No ffmpeg · local only'];
  if (s?.proxy?.enabled) {
    bits.push(`Proxy ${s.proxy.scheme}://${s.proxy.host}:${s.proxy.port}`);
  }
  setText(els.footerNote, bits.join(' · '));
}

function setOptionsStatus(text, isError = false) {
  if (!els.optionsStatus) return;
  els.optionsStatus.hidden = !text;
  els.optionsStatus.textContent = text || '';
  els.optionsStatus.classList.toggle('is-error', isError);
}

async function refreshStreams() {
  try {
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
    const proxyNote = res.proxyEnabled ? ' · proxy on' : '';
    if (count === 0) {
      setStatus(
        watching
          ? `Watching for video streams…${proxyNote}`
          : `Listening paused${proxyNote}`,
      );
    } else {
      setStatus(`${count} stream${count === 1 ? '' : 's'} detected${proxyNote}`);
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), 'is-error');
  }
}

function updateWatchButton() {
  if (!els.watch) return;
  els.watch.setAttribute('aria-pressed', watching ? 'true' : 'false');
  setText(el('watch-label'), watching ? 'Listening' : 'Paused');
}

async function onScanOnly() {
  setDisabled(els.scan, true);
  setStatus('Scanning page for streams…', 'is-scanning');
  try {
    await send(MSG.START_WATCHING);
    watching = true;
    updateWatchButton();
    await send(MSG.SCAN_DOM).catch(() => {});
    await refreshStreams();
    if (streamsByUrl.size === 0) {
      setStatus('No streams yet — play the video, then Scan again');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(msg, 'is-error');
    showToast(msg, true);
  } finally {
    setDisabled(els.scan, false);
  }
}

async function onReloadScan() {
  setDisabled(els.refresh, true);
  setStatus('Reloading page once, then scanning…', 'is-scanning');
  streamsByUrl.clear();
  lastRenderKey = '';
  renderStreams(true);

  try {
    await send(MSG.START_WATCHING);
    watching = true;
    updateWatchButton();
    const res = await send(MSG.REFRESH_TAB);
    if (!res?.ok) throw new Error(res?.error || 'Reload failed');

    let tries = 0;
    const wait = setInterval(async () => {
      tries += 1;
      await refreshStreams();
      if (streamsByUrl.size > 0 || tries >= 12) {
        clearInterval(wait);
        setDisabled(els.refresh, false);
        if (streamsByUrl.size === 0) {
          setStatus('No streams yet — play the video, then Scan again');
        }
      }
    }, 1000);
  } catch (err) {
    setDisabled(els.refresh, false);
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(msg, 'is-error');
    showToast(msg, true);
  }
}

async function toggleWatch() {
  try {
    if (watching) {
      await send(MSG.STOP_WATCHING);
      watching = false;
      setStatus('Listening paused');
    } else {
      await send(MSG.START_WATCHING);
      watching = true;
      setStatus('Watching for video streams…');
    }
    updateWatchButton();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), true);
  }
}

async function clearList() {
  await send(MSG.CLEAR_STREAMS);
  streamsByUrl.clear();
  lastRenderKey = '';
  renderStreams(true);
  setStatus('List cleared — still listening');
}

function toggleOptions() {
  if (!els.optionsPanel || !els.optionsBtn) return;
  const open = els.optionsPanel.hidden;
  els.optionsPanel.hidden = !open;
  els.optionsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  document.body.classList.toggle('options-open', open);
}

async function saveOptions() {
  setOptionsStatus('Saving…');
  try {
    const res = await send(MSG.SAVE_SETTINGS, { settings: readOptionsForm() });
    if (!res?.ok) {
      setOptionsStatus(res?.error || 'Save failed', true);
      return;
    }
    fillOptionsForm(res.settings);
    const proxy = res.proxy;
    if (proxy && !proxy.ok && res.settings.proxy.enabled) {
      setOptionsStatus(proxy.error || 'Proxy failed', true);
      showToast(proxy.error || 'Proxy failed', true);
      return;
    }
    const warn = proxy?.warning ? ` — ${proxy.warning}` : '';
    setOptionsStatus(`Saved${res.settings.proxy.enabled ? ' · proxy on' : ''}${warn}`);
    showToast('Options saved');
    updateFooter(res.settings);
  } catch (err) {
    setOptionsStatus(err instanceof Error ? err.message : String(err), true);
  }
}

async function testProxy() {
  setOptionsStatus('Testing proxy…');
  try {
    await saveOptions();
    const res = await send(MSG.TEST_PROXY);
    if (!res?.ok) {
      setOptionsStatus(res?.error || 'Proxy test failed', true);
      showToast(res?.error || 'Proxy test failed', true);
      return;
    }
    setOptionsStatus(`Proxy OK · exit IP ${res.ip}`);
    showToast(`Proxy IP ${res.ip}`);
  } catch (err) {
    setOptionsStatus(err instanceof Error ? err.message : String(err), true);
  }
}

// --- Event wiring (null-safe) ---
on(els.scan, 'click', () => onScanOnly().catch((e) => showToast(String(e), true)));
on(els.refresh, 'click', () => onReloadScan().catch((e) => showToast(String(e), true)));
on(els.watch, 'click', () => toggleWatch());
on(els.clear, 'click', () => clearList().catch((e) => showToast(String(e), true)));
on(els.optionsBtn, 'click', toggleOptions);
on(els.saveOptions, 'click', () => saveOptions());
on(els.testProxy, 'click', () => testProxy());
on(els.concurrency, 'input', () => setText(els.concurrencyVal, els.concurrency?.value));
on(els.retries, 'input', () => setText(els.retriesVal, els.retries?.value));

on(els.clearCompleted, 'click', async () => {
  await send(MSG.CLEAR_COMPLETED_QUEUE);
  await refreshQueue();
});
on(els.clearHistory, 'click', async () => {
  await send(MSG.CLEAR_HISTORY);
  historyJobs = [];
  renderHistory();
});

document.querySelectorAll('.tab').forEach((btn) => {
  on(btn, 'click', () => {
    switchTab(btn.dataset.tab || 'streams');
    if (btn.dataset.tab === 'queue') refreshQueue();
    if (btn.dataset.tab === 'history') refreshHistory();
  });
});

if (browser?.runtime?.onMessage) {
  browser.runtime.onMessage.addListener((message) => {
    if (!message?.type) return;

    if (message.type === MSG.STREAMS_UPDATED) {
      refreshStreams().catch(() => {});
      return;
    }

    if (message.type === MSG.QUEUE_UPDATED) {
      if (Array.isArray(message.queue)) {
        queueJobs = message.queue;
        renderQueue();
      } else {
        refreshQueue().catch(() => {});
      }
      const done = message.job;
      if (done?.status === JobStatus.DONE && done.filename) {
        showToast(`Saved ${done.filename}`);
        setStatus(`Downloaded ${done.filename}`);
        refreshHistory().catch(() => {});
      } else if (done?.status === JobStatus.ERROR) {
        showToast(done.error || 'Download failed', true);
        setStatus(done.error || 'Download failed', 'is-error');
        refreshHistory().catch(() => {});
      }
      return;
    }

    if (message.type === MSG.DOWNLOAD_PROGRESS) {
      // Progress is reflected via QUEUE_UPDATED; keep soft status line only
      if (message.message && activeTab === 'queue') {
        setStatus(message.message, 'is-scanning');
      }
    }
  });
}

async function init() {
  switchTab('streams');
  try {
    const settingsRes = await send(MSG.GET_SETTINGS);
    if (settingsRes?.ok) fillOptionsForm(settingsRes.settings);
  } catch {
    // defaults in form HTML
  }

  await send(MSG.START_WATCHING).catch(() => {});
  await send(MSG.SCAN_DOM).catch(() => {});
  await refreshStreams();
  await refreshQueue();
  await refreshHistory();
}

init().catch((err) => {
  setStatus(err instanceof Error ? err.message : String(err), 'is-error');
});
