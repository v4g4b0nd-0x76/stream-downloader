import { browser } from '../lib/browser.js';
import { MSG } from '../lib/messages.js';
import {
  interpretDownloadResponse,
  isActiveStatus,
  JobStatus,
} from '../lib/download-queue.js';
import { createYoutubeVariants, cleanYoutubeWatchUrl } from '../lib/smart-detect.js';
import {
  spotifyLabel,
  createSpotifyBitrates,
  spotifyOutputTemplate,
} from '../lib/spotify.js';
import {
  parseHumanDuration,
  estimateHlsBytes,
  spotifyBitrateKbps,
  estimateSpotifyBytes,
} from '../lib/size.js';
import { canShareToTelegram, telegramDeepLink } from '../lib/telegram.js';
import { isAudioFormat, qualitiesForFormat } from '../lib/platforms.js';
import {
  createDefaultChoices,
  resolveInitialFormat,
  resolveInitialQuality,
  updateRecentChoices,
  RECENT_CHOICES_KEY,
} from '../lib/user-choices.js';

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
  optionsClose: el('btn-options-close'),
  emptyScan: el('btn-empty-scan'),
  emptyReload: el('btn-empty-reload'),
  saveOptions: el('btn-save-options'),
  testProxy: el('btn-test-proxy'),
  recheckYtDlp: el('btn-recheck-ytdlp'),
  copyInstallCmd: el('btn-copy-install-cmd'),
  optionsStatus: el('options-status'),
  statusBar: el('status-bar'),
  statusText: el('status-text'),
  empty: el('empty-state'),
  list: el('stream-list'),
  template: el('stream-template'),
  addForm: el('add-form'),
  addInput: el('add-input'),
  addSubmit: el('add-submit'),
  addHint: el('add-hint'),
  searchResults: el('search-result-list'),
  toast: el('toast'),
  footerNote: el('footer-note'),
  concurrency: el('opt-concurrency'),
  concurrencyVal: el('concurrency-val'),
  parallel: el('opt-parallel'),
  parallelVal: el('parallel-val'),
  retries: el('opt-retries'),
  retriesVal: el('retries-val'),
  format: el('opt-format'),
  maxLive: el('opt-max-live'),
  filename: el('opt-filename'),
  saveAs: el('opt-save-as'),
  highest: el('opt-highest'),
  smart: el('opt-smart'),
  dom: el('opt-dom'),
  ytdlp: el('opt-ytdlp'),
  adult: el('opt-adult'),
  spotifyCookies: el('opt-spotify-cookies'),
  spotifyUserAuth: el('opt-spotify-user-auth'),
  ytdlpStatus: el('ytdlp-status'),
  ytdlpDot: el('ytdlp-dot'),
  ytdlpWarning: el('ytdlp-warning'),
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
let spotdlAvailable = true;
let activeTab = 'streams';
let lastStatusText = '';
let lastRenderKey = '';
let toastTimer = null;
let userPreferences = createDefaultChoices();

async function loadUserPreferences() {
  try {
    const res = await browser?.storage?.local?.get(RECENT_CHOICES_KEY);
    if (res && res[RECENT_CHOICES_KEY]) {
      userPreferences = {
        ...createDefaultChoices(),
        ...res[RECENT_CHOICES_KEY],
        byKind: { ...(res[RECENT_CHOICES_KEY].byKind || {}) },
        byUrl: { ...(res[RECENT_CHOICES_KEY].byUrl || {}) },
      };
    }
  } catch (err) {
    console.warn('[choices] failed to load choices', err);
  }
}

function recordChoice({ url, kind, format, quality }) {
  userPreferences = updateRecentChoices(userPreferences, { url, kind, format, quality });
  browser?.storage?.local?.set({ [RECENT_CHOICES_KEY]: userPreferences }).catch(() => {});
}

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

function truncateText(text, max = 120) {
  const value = String(text || '').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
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

function formatChapterTime(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

const hlsDurationCache = new Map();

async function hlsDurationFor(url, stream) {
  if (!url) return 0;
  if (hlsDurationCache.has(url)) return hlsDurationCache.get(url);

  const parsed = stream.url === url ? stream.parsed : null;
  if (parsed?.segments?.length) {
    const duration = parsed.segments.reduce((sum, seg) => sum + (seg.duration || 0), 0);
    if (duration > 0) {
      hlsDurationCache.set(url, duration);
      return duration;
    }
  }

  try {
    const res = await send(MSG.INSPECT_PLAYLIST, {
      url,
      pageUrl: stream.pageUrl,
      tabId: stream.tabId,
    });
    const duration = res?.ok ? Number(res.info?.durationApprox) || 0 : 0;
    hlsDurationCache.set(url, duration);
    return duration;
  } catch {
    hlsDurationCache.set(url, 0);
    return 0;
  }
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
  if (el('main')) el('main').scrollTop = 0;
}

function variantOptions(streamOrParsed) {
  if (!streamOrParsed) return [{ value: '', label: 'Best available' }];
  const parsed = streamOrParsed.parsed || streamOrParsed;
  const variants = streamOrParsed.variants || parsed?.variants;
  if (variants && variants.length > 0) {
    return variants.map((v) => ({
      value: v.url,
      label:
        v.label ||
        v.name ||
        (v.resolution ? (v.resolution.includes('x') ? `${v.resolution.split('x')[1]}p` : v.resolution) : '') ||
        (v.bandwidth ? `${Math.round(v.bandwidth / 1000)} kbps` : '') ||
        'Variant',
    }));
  }
  return [{ value: '', label: 'Single quality' }];
}

function hasYoutubePlaylistParam(url) {
  try {
    const u = new URL(url);
    const isYoutube = u.hostname.includes('youtube.com') || u.hostname.includes('youtu.be');
    return isYoutube && !!u.searchParams.get('list');
  } catch {
    return false;
  }
}

function buildYtDlpCommand(stream, format = 'mp4', quality = '', allowPlaylist = false) {
  if (stream.kind === 'spotify') {
    const fmt = format || 'mp3';
    const bitrate = fmt === 'flac' ? 'auto' : quality || '128k';
    const output = spotifyOutputTemplate(stream.spotifyType);
    return `spotdl download "${stream.url}" --format ${fmt} --bitrate ${bitrate} --output "${output}"`;
  }
  const isPlaylist = stream.kind === 'youtube-playlist';
  const usePlaylist = allowPlaylist || isPlaylist;
  let targetUrl = isPlaylist
    ? (stream.playlistUrl || stream.pageUrl || stream.url)
    : (stream.pageUrl || stream.url);
  if (!usePlaylist) {
    targetUrl = cleanYoutubeWatchUrl(targetUrl, false);
  }
  const playlistFlag = usePlaylist ? '--yes-playlist' : '--no-playlist';
  const useIndexSuffix = isPlaylist || (usePlaylist && hasYoutubePlaylistParam(targetUrl));
  const outputFlag = useIndexSuffix
    ? ' -o "%(title)s [%(playlist_index)02d].%(ext)s"'
    : '';
  const isAudio = format === 'mp3' || format === 'm4a';
  if (isAudio) {
    return `yt-dlp ${playlistFlag}${outputFlag} -x --audio-format ${format || 'mp3'} "${targetUrl}"`;
  }
  let height = null;
  if (quality && /^\d+p?$/i.test(quality)) {
    height = parseInt(quality, 10);
  }
  if (height) {
    return `yt-dlp ${playlistFlag}${outputFlag} -f "bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best" --merge-output-format mp4 "${targetUrl}"`;
  }
  return `yt-dlp ${playlistFlag}${outputFlag} -f "bestvideo+bestaudio/best" --merge-output-format mp4 "${targetUrl}"`;
}

async function refreshYtDlpStatus() {
  if (!els.ytdlpStatus) return;
  if (els.ytdlpWarning) {
    els.ytdlpWarning.hidden = true;
    els.ytdlpWarning.textContent = '';
  }
  try {
    const res = await send(MSG.CHECK_YTDLP);
    const info = res?.info;
    const hasYtDlp = !!info?.available || !!info?.ytdlp;
    const hasSpotDl = !!info?.spotdl;

    if (hasYtDlp || hasSpotDl) {
      const bits = [];
      if (hasYtDlp) bits.push(`yt-dlp${info.version ? ` v${info.version}` : ''}`);
      if (hasSpotDl) bits.push(`spotDL${info.spotdlVersion ? ` v${info.spotdlVersion}` : ''}`);
      if (info.ffmpeg) bits.push('ffmpeg');
      if (info.jsRuntime) bits.push(`js ${info.jsRuntime}`);
      const missing = [];
      if (!hasYtDlp) missing.push('yt-dlp');
      if (!hasSpotDl) missing.push('spotDL');
      if (!info.jsRuntime) missing.push('js runtime');
      if (missing.length) bits.push(`missing ${missing.join(' + ')}`);
      setText(els.ytdlpStatus, bits.join(' · '));
      const level = missing.length ? 'var(--warn)' : 'var(--ok)';
      els.ytdlpStatus.style.color = level;
      if (els.ytdlpDot) els.ytdlpDot.style.background = level;
      els.ytdlpStatus.title = [
        info.path || info.ytdlp ? `yt-dlp: ${info.path || info.ytdlp}` : '',
        info.spotdlPath ? `spotDL: ${info.spotdlPath}` : '',
        missing.length ? 'Install missing tools, then click Check connection' : '',
      ]
        .filter(Boolean)
        .join('\n');
    } else {
      const extId = browser?.runtime?.id ? ` [ID: ${browser.runtime.id}]` : '';
      const errReason = info?.error ? `: ${info.error}` : '';
      setText(els.ytdlpStatus, `Not connected${errReason}${extId}`);
      els.ytdlpStatus.style.color = 'var(--danger)';
      if (els.ytdlpDot) els.ytdlpDot.style.background = 'var(--danger)';
      els.ytdlpStatus.title =
        info?.error ||
        'Run ./scripts/install-host.sh to install the native bridge, and pipx install spotdl for Spotify';
    }
    const warnings = Array.isArray(info?.ytdlpWarnings) ? info.ytdlpWarnings : [];
    if (els.ytdlpWarning && warnings.length) {
      els.ytdlpWarning.hidden = false;
      els.ytdlpWarning.textContent = warnings.join(' ');
    }
  } catch (err) {
    setText(els.ytdlpStatus, `Host error: ${err?.message || err}`);
    els.ytdlpStatus.style.color = 'var(--danger)';
    if (els.ytdlpDot) els.ytdlpDot.style.background = 'var(--danger)';
  }
}

function formatDisplayName(fmt) {
  switch (fmt?.toLowerCase()) {
    case 'mp4':
      return 'MP4 (Video)';
    case 'mp3':
      return 'MP3 (Audio)';
    case 'm4a':
      return 'M4A (AAC Audio)';
    case 'opus':
      return 'Opus (Audio)';
    case 'flac':
      return 'FLAC (Lossless)';
    case 'aac':
      return 'AAC (Audio)';
    case 'ts':
      return 'MPEG-TS';
    case 'webm':
      return 'WebM';
    case 'auto':
      return 'Auto';
    default:
      return (fmt || '').toUpperCase();
  }
}

function getAvailableFormats(stream) {
  if (Array.isArray(stream.availableFormats) && stream.availableFormats.length) {
    return stream.availableFormats;
  }
  if (stream.kind === 'platform' || stream.kind === 'generic') {
    return stream.formats?.length ? stream.formats : ['mp4', 'mp3'];
  }
  if (stream.kind === 'spotify') return ['mp3', 'm4a', 'opus', 'flac'];
  if (stream.kind === 'audio') return ['m4a', 'mp3'];
  if (stream.kind === 'youtube' || stream.kind === 'youtube-playlist') return ['mp4', 'mp3'];
  if (stream.kind === 'progressive') {
    return /\.webm/i.test(stream.url) ? ['webm', 'm4a', 'mp3'] : ['mp4', 'm4a', 'mp3'];
  }
  if (stream.kind === 'hls' || stream.parsed) {
    if (stream.parsed?.segmentFormat === 'fmp4') return ['mp4', 'm4a'];
    if (stream.parsed?.segmentFormat === 'ts') return ['ts', 'm4a'];
    return ['mp4', 'ts', 'm4a'];
  }
  return [];
}

function buildBadges(stream) {
  const badges = [];
  const kind = stream.kind || (stream.parsed ? 'hls' : 'unknown');

  if (kind === 'spotify') {
    badges.push({
      text: `Spotify ${spotifyLabel(stream.spotifyType)}`,
      cls: 'badge-master',
    });
    if (stream.nowPlaying) {
      badges.push({ text: 'Now playing', cls: 'badge-live' });
    }
  } else if (kind === 'youtube-playlist') {
    badges.push({ text: 'YouTube Playlist', cls: 'badge-master' });
    if (stream.itemCount) {
      badges.push({ text: `${stream.itemCount} videos`, cls: 'badge-format' });
    }
  } else if (kind === 'youtube') {
    badges.push({ text: 'YouTube', cls: 'badge-live' });
    if (stream.label && !stream.label.toLowerCase().includes('youtube')) {
      badges.push({ text: stream.label, cls: 'badge-media' });
    }
  } else if (kind === 'platform') {
    badges.push({
      text: stream.platformLabel || 'Web',
      cls: 'badge-master',
    });
    if (stream.category && stream.category !== 'video') {
      badges.push({ text: stream.category, cls: 'badge-format' });
    }
  } else if (kind === 'generic') {
    badges.push({ text: 'Web video', cls: 'badge-media' });
  } else if (kind === 'audio') {
    badges.push({ text: stream.label || 'Audio', cls: 'badge-format' });
  } else if (kind === 'hls') {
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
  if (stream.kind === 'spotify') {
    return [
      truncateText(stream.description, 120) ||
        `Spotify ${spotifyLabel(stream.spotifyType)}`,
      'cover + tags via spotDL',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (stream.kind === 'youtube-playlist') {
    const count = stream.itemCount ? `${stream.itemCount} videos` : 'All playlist videos';
    return `${count} · saves as “Title [NN].mp4 / .mp3” · yt-dlp`;
  }
  if (stream.kind === 'youtube') {
    return [
      stream.chapters?.length ? `${stream.chapters.length} chapters` : null,
      'native yt-dlp',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (stream.kind === 'platform' || stream.kind === 'generic') {
    return (
      [
        stream.extractor || 'yt-dlp',
        stream.uploader,
        formatDuration(stream.duration),
        'native yt-dlp',
      ]
        .filter(Boolean)
        .join(' · ') || 'Native yt-dlp'
    );
  }
  if (stream.kind === 'progressive') {
    return (
      [stream.contentType, stream.reason].filter(Boolean).join(' · ') ||
      'Direct video file'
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
        s.pageUrl || '',
        s.kind,
        s.label,
        s.parsed?.type,
        s.parsed?.encrypted,
        s.parsed?.supportsAes128,
        s.parsed?.variants?.length || 0,
        s.parsed?.segments?.length || 0,
        s.playlistId || '',
        s.itemCount || 0,
        s.spotifyType || '',
        s.spotifyId || '',
        s.platformLabel || '',
        s.category || '',
        s.defaultFormat || '',
        s.formatCount || 0,
        s.duration || 0,
        s.coverUrl || '',
        s.description || '',
        s.nowPlaying ? 1 : 0,
        s.contentLength || 0,
        (s.chapters || []).map((c) => `${c.start}-${c.end}:${c.title}`).join('|'),
        s.downloadable,
      ].join(':'),
    )
    .join('|');
}

function looksLikeUrl(value) {
  return /^(https?:\/\/|spotify:)/i.test(String(value || '').trim());
}

function setAddHint(text, isError = false) {
  if (!els.addHint) return;
  els.addHint.textContent = text || '';
  els.addHint.hidden = !text;
  els.addHint.classList.toggle('is-error', !!isError);
}

function renderSearchResults(results) {
  if (!els.searchResults) return;
  els.searchResults.innerHTML = '';
  if (!results.length) {
    els.searchResults.hidden = true;
    return;
  }
  for (const result of results) {
    const li = document.createElement('li');
    li.className = 'search-result';
    const main = document.createElement('div');
    main.className = 'search-result-main';
    const title = document.createElement('strong');
    title.textContent = result.title;
    const meta = document.createElement('span');
    meta.className = 'search-result-meta';
    meta.textContent = [result.platformLabel, formatDuration(result.duration)]
      .filter(Boolean)
      .join(' · ');
    main.append(title, meta);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-small';
    btn.textContent = 'Add';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Adding…';
      const ok = await inspectManualUrl(result.url);
      if (!ok) {
        btn.disabled = false;
        btn.textContent = 'Add';
      }
    });
    li.append(main, btn);
    els.searchResults.appendChild(li);
  }
  els.searchResults.hidden = false;
}

async function inspectManualUrl(url) {
  setStatus('Inspecting link…', 'is-scanning');
  setAddHint('Reading link metadata…');
  try {
    const res = await send(MSG.INSPECT_SOURCE, { url });
    if (!res?.ok) {
      setAddHint(res?.error || 'Could not inspect that link', true);
      setStatus(res?.error || 'Could not inspect that link', 'is-error');
      return false;
    }
    renderSearchResults([]);
    if (els.addInput) els.addInput.value = '';
    setAddHint('');
    await refreshStreams();
    switchTab('streams');
    showToast('Link added to Streams');
    setStatus(`Added ${res.source?.title || url}`, 'is-scanning');
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setAddHint(message, true);
    setStatus(message, 'is-error');
    return false;
  }
}

async function handleAddSubmit(event) {
  event?.preventDefault?.();
  const value = String(els.addInput?.value || '').trim();
  if (!value) return;

  if (looksLikeUrl(value)) {
    await inspectManualUrl(value);
    return;
  }

  setAddHint(`Searching “${value}”…`);
  setStatus(`Searching “${value}”…`, 'is-scanning');
  renderSearchResults([]);
  try {
    const res = await send(MSG.SEARCH_SOURCES, {
      query: value,
      limit: 10,
      includeAdult: !!settings?.showAdultSites,
    });
    if (!res?.ok) {
      setAddHint(res?.error || 'Search failed', true);
      setStatus(res?.error || 'Search failed', 'is-error');
      return;
    }
    const results = res.results || [];
    if (!results.length) {
      setAddHint(`No results for “${value}”`, true);
      setStatus(`No results for “${value}”`);
      return;
    }
    renderSearchResults(results);
    setAddHint(
      `${results.length} result${results.length === 1 ? '' : 's'} — pick one to add`,
    );
    setStatus(
      `Found ${results.length} result${results.length === 1 ? '' : 's'}`,
      'is-scanning',
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setAddHint(message, true);
    setStatus(message, 'is-error');
  }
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
    const kind = card.dataset.kind;
    if (!url) return;
    const format = $('.format', card)?.value;
    const quality = $('.quality', card)?.value;
    if (format || quality) {
      recordChoice({ url, kind, format, quality });
    }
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
    node.dataset.kind = stream.kind || '';
    const badgesEl = $('.badges', node);
    const urlEl = $('.stream-url', node);
    const timeEl = $('.stream-time', node);
    const metaEl = $('.stream-meta', node);
    const qualityEl = $('.quality', node);
    const formatEl = $('.format', node);
    const controls = $('.stream-controls', node);
    const downloadBtn = $('.btn-download', node);
    const errorEl = $('.stream-error', node);
    const sizeEl = $('.stream-size', node);
    const sizeValueEl = $('.stream-size-value', node);

    for (const b of buildBadges(stream)) {
      const span = document.createElement('span');
      span.className = `badge ${b.cls}`;
      span.textContent = b.text;
      badgesEl?.appendChild(span);
    }

    if (urlEl) {
      urlEl.textContent = stream.title || truncateUrl(stream.url);
      urlEl.title = stream.title ? `${stream.title} (${stream.url})` : stream.url;
    }
    const endpointEl = $('.stream-endpoint', node);
    if (endpointEl) {
      endpointEl.textContent = truncateUrl(stream.url, 96);
      endpointEl.title = stream.url;
    }
    if (timeEl) {
      timeEl.textContent = formatTime(stream.detectedAt);
      if (stream.detectedAt) timeEl.dateTime = new Date(stream.detectedAt).toISOString();
    }
    setText(metaEl, metaLine(stream));

    const isPlaylist = stream.kind === 'youtube-playlist';
    const isSpotify = stream.kind === 'spotify';
    const isYt = stream.kind === 'youtube' || isPlaylist;
    const isPlatform =
      stream.kind === 'platform' || stream.kind === 'generic';
    const platformQualities = isPlatform
      ? qualitiesForFormat(stream, stream.defaultFormat)
      : [];
    const isHls = stream.kind === 'hls' || !!stream.parsed || (stream.url && stream.url.includes('.m3u8'));
    const isDash = stream.kind === 'dash';
    const aesOk =
      !stream.parsed?.encrypted ||
      stream.parsed.supportsAes128 ||
      stream.parsed.encryptionMethod === 'AES-128';
    const unsupportedCrypto = stream.parsed?.encrypted && !aesOk;

    const formats = getAvailableFormats(stream);
    const hasQualityChoice =
      isSpotify ||
      isYt ||
      (isPlatform &&
        !isAudioFormat(stream.defaultFormat) &&
        platformQualities.length > 1) ||
      (isHls && (stream.variants?.length || 0) >= 1) ||
      (isHls && stream.parsed?.type === 'master' && (stream.parsed.variants?.length || 0) >= 1);
    const hasFormatChoice = formats.length > 1;

    const qualityField = $('.field-quality', node);
    const formatField = $('.field-format', node);
    const copyCmdBtn = $('.btn-copy-cmd', node);
    const downloadLabel = $('.btn-label', node);
    if (downloadLabel && isPlaylist) downloadLabel.textContent = 'Download playlist';
    if (downloadLabel && isSpotify) {
      downloadLabel.textContent = `Download ${spotifyLabel(stream.spotifyType).toLowerCase()}`;
    }

    const qualityLabelEl = $('.field-quality .field-label', node);
    if (qualityLabelEl && isSpotify) qualityLabelEl.textContent = 'Bitrate';

    const coverEl = $('.stream-cover', node);
    const coverImg = $('.stream-cover img', node);
    if (coverEl && coverImg) {
      if ((isSpotify || isPlatform) && stream.coverUrl) {
        coverEl.hidden = false;
        coverImg.src = stream.coverUrl;
        coverImg.alt = stream.title ? `${stream.title} cover` : 'Cover art';
      } else {
        coverEl.hidden = true;
        coverImg.removeAttribute('src');
      }
    }

    const telegramBtn = $('.stream-telegram', node);
    if (telegramBtn) {
      const canTelegram = canShareToTelegram(stream);
      telegramBtn.hidden = !canTelegram;
      if (canTelegram) {
        telegramBtn.addEventListener('click', async () => {
          const target = stream.pageUrl;
          const deepLink = telegramDeepLink(target);
          try {
            await navigator.clipboard.writeText(target);
          } catch {
            // Clipboard is a convenience; the deep link still opens.
          }
          if (!deepLink) return;
          try {
            if (browser?.tabs?.create) {
              await browser.tabs.create({ url: deepLink });
            } else {
              window.open(deepLink, '_blank', 'noopener');
            }
          } catch {
            window.open(deepLink, '_blank', 'noopener');
          }
        });
      }
    }

    let activeFormat = resolveInitialFormat({
      stream,
      formats,
      recentChoices: userPreferences,
      settings,
    });

    function populateQualities(selectedFmt) {
      if (!qualityEl) return;
      qualityEl.innerHTML = '';
      const opts = isSpotify
        ? createSpotifyBitrates(selectedFmt, !!settings?.spotifyCookieFile)
        : isYt
          ? createYoutubeVariants(selectedFmt === 'mp3')
          : isPlatform
            ? qualitiesForFormat(stream, selectedFmt).map((item) => ({
                value: item.id,
                label: item.label || item.id,
              }))
            : variantOptions(stream);
      for (const opt of opts) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        qualityEl.appendChild(o);
      }
      const chosenQuality = resolveInitialQuality({
        stream,
        format: selectedFmt,
        availableQualities: opts,
        recentChoices: userPreferences,
        settings,
      });
      if (chosenQuality) {
        qualityEl.value = chosenQuality;
      }
    }

    let sizeToken = 0;
    async function updateSize() {
      if (!sizeEl || !sizeValueEl) return;
      if (isDash || stream.downloadable === false) {
        sizeEl.hidden = true;
        return;
      }

      sizeEl.hidden = false;
      const token = ++sizeToken;
      const fmt = formatEl?.value || activeFormat;
      const quality = qualityEl?.value || '';
      sizeValueEl.textContent = 'checking…';

      if (isPlatform) {
        const selected = qualitiesForFormat(stream, fmt).find(
          (item) => item.id === quality,
        );
        sizeValueEl.textContent = selected?.sizeBytes
          ? `${formatSize(selected.sizeBytes)} (from metadata)`
          : 'resolved by yt-dlp during download';
        return;
      }

      if (isSpotify) {
        if (fmt === 'flac') {
          sizeValueEl.textContent = 'lossless size resolved during download';
          return;
        }
        const duration =
          parseHumanDuration(stream.description) || parseHumanDuration(stream.title);
        const bytes = estimateSpotifyBytes(duration, quality);
        if (bytes > 0) {
          const kbps = spotifyBitrateKbps(quality);
          const auto = quality !== '128k' && quality !== '256k';
          sizeValueEl.textContent = `≈ ${formatSize(bytes)} at ${kbps} kbps${
            auto ? ' (auto estimate)' : ' (estimate)'
          }`;
        } else {
          sizeValueEl.textContent = 'resolved by spotDL during download';
        }
        return;
      }

      if (isHls) {
        const variants = stream.variants || stream.parsed?.variants || [];
        const variant = variants.find((v) => v.url === quality) || variants[0];
        if (!variant?.url) {
          sizeValueEl.textContent = 'unknown until download';
          return;
        }
        const bandwidth = Number(variant.averageBandwidth || variant.bandwidth || 0);
        if (!bandwidth) {
          sizeValueEl.textContent = 'unknown (no bitrate metadata)';
          return;
        }
        sizeValueEl.textContent = 'estimating…';
        const duration = await hlsDurationFor(variant.url, stream);
        if (token !== sizeToken) return;
        const bytes = estimateHlsBytes(bandwidth, duration);
        if (!bytes) {
          sizeValueEl.textContent = 'unknown (no duration metadata)';
          return;
        }
        sizeValueEl.textContent = `≈ ${formatSize(bytes)} at ${Math.round(
          bandwidth / 1000,
        )} kbps (estimate)`;
        return;
      }

      if (isYt) {
        if (isPlaylist) {
          sizeValueEl.textContent = 'resolved per item by yt-dlp';
          return;
        }
        const detected = formatSize(stream.contentLength);
        sizeValueEl.textContent = detected
          ? `${detected} (detected stream)`
          : 'resolved by yt-dlp during download';
        return;
      }

      if (stream.kind === 'progressive' || stream.kind === 'audio') {
        const exact = formatSize(stream.contentLength);
        sizeValueEl.textContent = exact || 'unknown (no Content-Length)';
        return;
      }

      sizeValueEl.textContent = 'resolved during download';
    }

    if (hasQualityChoice && qualityEl) {
      populateQualities(activeFormat);
      qualityEl.addEventListener('change', () => {
        recordChoice({
          url: stream.url,
          kind: stream.kind,
          format: formatEl?.value || activeFormat,
          quality: qualityEl.value,
        });
        updateSize().catch(() => {});
      });
      if (qualityField) qualityField.hidden = false;
    } else {
      if (qualityField) qualityField.hidden = true;
    }

    // Dynamic inspection fallback if variants are not yet loaded for HLS
    if (isHls && !stream.variants?.length && !stream.parsed?.variants?.length) {
      send(MSG.INSPECT_PLAYLIST, { url: stream.url, pageUrl: stream.pageUrl, tabId: stream.tabId })
        .then((res) => {
          if (res?.ok && res.info?.variants?.length) {
            stream.variants = res.info.variants;
            stream.parsed = {
              type: res.info.type,
              variants: res.info.variants,
              segmentFormat: res.info.segmentFormat,
              encrypted: res.info.encrypted,
              encryptionMethod: res.info.encryptionMethod,
            };
            populateQualities(formatEl?.value || activeFormat);
            if (qualityField) qualityField.hidden = false;
            if (controls) controls.hidden = false;
            updateSize().catch(() => {});
          }
        })
        .catch(() => {});
    }

    if (hasFormatChoice && formatEl) {
      formatEl.innerHTML = '';
      for (const f of formats) {
        const o = document.createElement('option');
        o.value = f;
        o.textContent = formatDisplayName(f);
        formatEl.appendChild(o);
      }
      formatEl.value = activeFormat;
      if (formatField) formatField.hidden = false;

      formatEl.addEventListener('change', () => {
        activeFormat = formatEl.value;
        if (isPlatform) {
          const nextQualities = qualitiesForFormat(stream, activeFormat);
          const showQuality =
            !isAudioFormat(activeFormat) && nextQualities.length > 1;
          if (showQuality) populateQualities(activeFormat);
          if (qualityField) qualityField.hidden = !showQuality;
        } else if ((isYt || isSpotify) && hasQualityChoice) {
          populateQualities(activeFormat);
        }
        recordChoice({
          url: stream.url,
          kind: stream.kind,
          format: activeFormat,
          quality: qualityEl?.value,
        });
        updateSize().catch(() => {});
      });
    } else {
      if (formatField) formatField.hidden = true;
      if (formatEl) formatEl.value = activeFormat;
    }

    if (controls) {
      controls.hidden = isDash || (!hasQualityChoice && !hasFormatChoice);
    }

    updateSize().catch(() => {});

    const chaptersEl = $('.stream-chapters', node);
    const chaptersCountEl = $('.stream-chapters-count', node);
    const chaptersAllBtn = $('.btn-chapters-all', node);
    const chapterListEl = $('.stream-chapter-list', node);
    const chapters = Array.isArray(stream.chapters) ? stream.chapters : [];
    if (chaptersEl && chapters.length >= 2 && stream.kind === 'youtube') {
      chaptersEl.hidden = false;
      if (chaptersCountEl) chaptersCountEl.textContent = String(chapters.length);
      if (chapterListEl) {
        chapterListEl.innerHTML = '';
        chapters.forEach((chapter, index) => {
          const item = document.createElement('li');
          item.className = 'stream-chapter';
          const time = document.createElement('time');
          time.className = 'stream-chapter-time';
          time.textContent = formatChapterTime(chapter.start);
          const title = document.createElement('span');
          title.className = 'stream-chapter-title';
          title.textContent = chapter.title;
          title.title = chapter.title;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'stream-chapter-download';
          btn.title = `Download ${chapter.title}`;
          btn.setAttribute('aria-label', `Download chapter ${chapter.title}`);
          btn.innerHTML =
            '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 4v10" stroke-linecap="round"></path><path d="M8 11l4 4 4-4" stroke-linecap="round" stroke-linejoin="round"></path><path d="M6 20h12" stroke-linecap="round"></path></svg>';
          btn.addEventListener('click', async () => {
            await enqueueDownload(stream, {
              selectedVariantUrl: qualityEl?.value || undefined,
              format: formatEl?.value || activeFormat,
              errorEl,
              chapter,
              chapterIndex: index,
            });
          });
          item.append(time, title, btn);
          chapterListEl.appendChild(item);
        });
      }
      if (chaptersAllBtn) {
        chaptersAllBtn.addEventListener('click', async () => {
          const label = chaptersAllBtn.textContent;
          chaptersAllBtn.disabled = true;
          chaptersAllBtn.textContent = 'Queueing…';
          let queued = 0;
          for (let i = 0; i < chapters.length; i += 1) {
            const result = await enqueueDownload(stream, {
              selectedVariantUrl: qualityEl?.value || undefined,
              format: formatEl?.value || activeFormat,
              errorEl,
              chapter: chapters[i],
              chapterIndex: i,
              silent: true,
            });
            if (result?.ok) queued += 1;
          }
          chaptersAllBtn.disabled = false;
          chaptersAllBtn.textContent = label;
          if (queued > 0) {
            showToast(`Queued ${queued} chapter${queued === 1 ? '' : 's'}`);
            setStatus(`Queued ${queued} chapters — open the Queue tab`, 'is-scanning');
            switchTab('queue');
            await refreshQueue();
          } else {
            showToast('Could not queue chapters', true);
          }
        });
      }
    } else if (chaptersEl) {
      chaptersEl.hidden = true;
    }

    if (copyCmdBtn) {
      if (isYt || stream.url.startsWith('http')) {
        copyCmdBtn.hidden = false;
        copyCmdBtn.addEventListener('click', async () => {
          const cmd = buildYtDlpCommand(
            stream,
            formatEl?.value || activeFormat,
            qualityEl?.value,
            isPlaylist,
          );
          try {
            await navigator.clipboard.writeText(cmd);
            showToast('Copied yt-dlp command to clipboard');
          } catch {
            const ok = window.prompt('Copy yt-dlp command:', cmd);
            if (ok !== null) showToast('Command ready');
          }
        });
      } else {
        copyCmdBtn.hidden = true;
      }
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

      if (isSpotify && !spotdlAvailable) {
        downloadBtn.disabled = true;
        if (downloadLabel) downloadLabel.textContent = 'spotDL not connected';
        if (errorEl) {
          errorEl.hidden = false;
          errorEl.textContent =
            'Install spotDL with "pipx install spotdl", then reconnect the native bridge in Settings.';
        }
      }

      downloadBtn.addEventListener('click', () => {
        const fmt = formatEl?.value || activeFormat;
        const q =
          isHls ||
          isYt ||
          isSpotify ||
          (isPlatform && !isAudioFormat(fmt))
            ? qualityEl?.value || undefined
            : undefined;
        recordChoice({
          url: stream.url,
          kind: stream.kind,
          format: fmt,
          quality: qualityEl?.value,
        });
        enqueueDownload(stream, {
          selectedVariantUrl: q,
          format: fmt,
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
  const trackLabel = job.itemCount
    ? `Track ${job.itemIndex || 0}/${job.itemCount}`
    : '';
  const metaBits = [
    trackLabel,
    job.format ? formatDisplayName(job.format) : null,
    formatSize(job.bytes),
    job.error,
  ]
    .filter(Boolean)
    .join(' · ');

  li.innerHTML = `
    <div class="job-top">
      <span class="job-status"></span>
      <span class="job-pct"></span>
    </div>
    <strong class="job-title"></strong>
    <p class="job-time"></p>
    <p class="job-meta"></p>
    <div class="job-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100">
      <div class="job-progress-fill"></div>
    </div>
    <ol class="job-trace" aria-label="Download steps"></ol>
    <div class="job-actions"></div>
  `;

  setText($('.job-status', li), statusLabel(job.status));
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
  if (job.status === JobStatus.DONE && job.filename && (!lines.length || !lines[lines.length - 1].startsWith('Saved'))) {
    lines.push(`Saved ${job.filename}`);
  }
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
        item.style.opacity = String(0.72 + age * 0.28);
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

async function enqueueDownload(
  stream,
  {
    selectedVariantUrl,
    format,
    errorEl,
    downloadBtn,
    chapter = null,
    chapterIndex = 0,
    silent = false,
  },
) {
  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }
  setDisabled(downloadBtn, true);
  const isChapter = Boolean(chapter);

  try {
    const result = await send(MSG.ENQUEUE_DOWNLOAD, {
      url: stream.url,
      pageUrl: stream.pageUrl || stream.url,
      selectedVariantUrl,
      format,
      kind: stream.kind || (stream.parsed ? 'hls' : 'hls'),
      title: stream.title || undefined,
      filename: isChapter ? `${stream.title || 'YouTube video'} — ${chapter.title}` : undefined,
      playlistId: stream.playlistId || undefined,
      spotifyType: stream.spotifyType || undefined,
      spotifyId: stream.spotifyId || undefined,
      coverUrl: stream.coverUrl || undefined,
      description: stream.description || undefined,
      chapterTitle: chapter?.title || undefined,
      sectionStart: chapter ? chapter.start : undefined,
      sectionEnd: chapter ? chapter.end : undefined,
      chapterIndex: isChapter ? chapterIndex : undefined,
    });

    const interpreted = interpretDownloadResponse(result);

    if (interpreted.kind === 'queued') {
      if (!silent) {
        const isPlaylist = stream.kind === 'youtube-playlist';
        const isSpotify = stream.kind === 'spotify';
        showToast(
          isChapter
            ? `Chapter queued — ${chapter.title}`
            : isSpotify
              ? `Spotify ${spotifyLabel(stream.spotifyType).toLowerCase()} queued — matching audio…`
              : isPlaylist
                ? 'Playlist queued — downloading all items…'
                : 'Added to Queue — downloading full video…',
        );
        setStatus(
          isChapter
            ? `Chapter queued — ${stream.title || 'YouTube video'}`
            : isSpotify
              ? 'Spotify queued — spotDL is resolving cover, tags and audio'
              : isPlaylist
                ? 'Playlist queued — open the Queue tab for item progress'
                : 'Download queued — open the Queue tab for progress',
          'is-scanning',
        );
        switchTab('queue');
      }
      if (result.queue) {
        queueJobs = result.queue;
        renderQueue();
      } else if (!silent) {
        await refreshQueue();
      }
      return { ok: true, ...interpreted };
    }

    // Immediate save path (progressive / sync) — only if filename is real
    if (!silent) {
      showToast(`Saved ${interpreted.filename}`);
      setStatus(`Downloaded ${interpreted.filename}`);
      switchTab('history');
      await refreshHistory();
      await refreshQueue();
    }
    return { ok: true, ...interpreted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent = msg;
    }
    if (!silent) {
      showToast(msg, true);
      setStatus(msg, 'is-error');
    }
    return { ok: false, error: msg };
  } finally {
    setDisabled(downloadBtn, false);
  }
}

function fillOptionsForm(s) {
  if (!s) return;
  settings = s;
  if (els.concurrency) els.concurrency.value = String(s.concurrency);
  setText(els.concurrencyVal, String(s.concurrency));
  if (els.parallel) els.parallel.value = String(s.maxParallelDownloads ?? 2);
  setText(els.parallelVal, String(s.maxParallelDownloads ?? 2));
  if (els.retries) els.retries.value = String(s.retries);
  setText(els.retriesVal, String(s.retries));
  if (els.format) els.format.value = s.defaultFormat;
  if (els.maxLive) els.maxLive.value = String(s.maxLiveSeconds ?? 3600);
  if (els.filename) els.filename.value = s.filenameTemplate;
  if (els.saveAs) els.saveAs.checked = !!s.saveAs;
  if (els.highest) els.highest.checked = !!s.preferHighestQuality;
  if (els.ytdlp) els.ytdlp.checked = s.useYtDlp !== false;
  if (els.adult) els.adult.checked = !!s.showAdultSites;
  if (els.spotifyCookies) els.spotifyCookies.value = s.spotifyCookieFile || '';
  if (els.spotifyUserAuth) els.spotifyUserAuth.checked = !!s.spotifyUserAuth;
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
    maxParallelDownloads: Number(els.parallel?.value || 2),
    retries: Number(els.retries?.value || 3),
    defaultFormat: els.format?.value || 'auto',
    maxLiveSeconds: Number(els.maxLive?.value || 3600),
    filenameTemplate: (els.filename?.value || '').trim() || '{title}',
    saveAs: !!els.saveAs?.checked,
    preferHighestQuality: !!els.highest?.checked,
    useYtDlp: !!els.ytdlp?.checked,
    showAdultSites: !!els.adult?.checked,
    spotifyCookieFile: (els.spotifyCookies?.value || '').trim(),
    spotifyUserAuth: !!els.spotifyUserAuth?.checked,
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
  const bits = ['Local processing'];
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
    spotdlAvailable = res.spotdlAvailable !== false;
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
  setDisabled(els.emptyScan, true);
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
    setDisabled(els.emptyScan, false);
  }
}

async function onReloadScan() {
  setDisabled(els.refresh, true);
  setDisabled(els.emptyReload, true);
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
        setDisabled(els.emptyReload, false);
        if (streamsByUrl.size === 0) {
          setStatus('No streams yet — play the video, then Scan again');
        }
      }
    }, 1000);
  } catch (err) {
    setDisabled(els.refresh, false);
    setDisabled(els.emptyReload, false);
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

function setOptionsOpen(open) {
  if (!els.optionsPanel || !els.optionsBtn) return;
  els.optionsPanel.hidden = !open;
  els.optionsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  els.optionsBtn.setAttribute('aria-label', open ? 'Close settings' : 'Open settings');
  els.optionsBtn.title = open ? 'Close settings' : 'Settings';
  document.body.classList.toggle('options-open', open);
  if (open) {
    els.optionsPanel.scrollTop = 0;
    refreshYtDlpStatus().catch(() => {});
    requestAnimationFrame(() => els.optionsClose?.focus());
  } else {
    requestAnimationFrame(() => els.optionsBtn?.focus());
  }
}

function toggleOptions() {
  if (!els.optionsPanel) return;
  setOptionsOpen(els.optionsPanel.hidden);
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
    renderStreams();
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
on(els.emptyScan, 'click', () => onScanOnly().catch((e) => showToast(String(e), true)));
on(els.emptyReload, 'click', () => onReloadScan().catch((e) => showToast(String(e), true)));
on(els.watch, 'click', () => toggleWatch());
on(els.clear, 'click', () => clearList().catch((e) => showToast(String(e), true)));
on(els.optionsBtn, 'click', toggleOptions);
on(els.optionsClose, 'click', () => setOptionsOpen(false));
on(els.saveOptions, 'click', () => saveOptions());
on(els.testProxy, 'click', () => testProxy());
on(els.recheckYtDlp, 'click', async () => {
  setText(els.ytdlpStatus, 'Checking…');
  els.ytdlpStatus.style.color = 'var(--ink-3)';
  await refreshYtDlpStatus();
  await refreshStreams();
  showToast('Checked native bridge');
});
on(els.copyInstallCmd, 'click', async () => {
  const extId = browser?.runtime?.id || '';
  const cmd = `./scripts/install-host.sh ${extId} && pipx install spotdl && pipx inject spotdl pysocks`;
  try {
    await navigator.clipboard.writeText(cmd);
    showToast('Copied native bridge setup command');
  } catch {
    showToast(`Run in terminal: ${cmd}`);
  }
});
on(els.concurrency, 'input', () => setText(els.concurrencyVal, els.concurrency?.value));
on(els.parallel, 'input', () => setText(els.parallelVal, els.parallel?.value));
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
  on(els.addForm, 'submit', handleAddSubmit);
  try {
    const settingsRes = await send(MSG.GET_SETTINGS);
    if (settingsRes?.ok) fillOptionsForm(settingsRes.settings);
  } catch {
    // defaults in form HTML
  }

  await loadUserPreferences().catch(() => {});

  refreshYtDlpStatus().catch(() => {});
  await send(MSG.START_WATCHING).catch(() => {});
  await send(MSG.SCAN_DOM).catch(() => {});
  await refreshStreams();
  await refreshQueue();
  await refreshHistory();
}

init().catch((err) => {
  setStatus(err instanceof Error ? err.message : String(err), 'is-error');
});
