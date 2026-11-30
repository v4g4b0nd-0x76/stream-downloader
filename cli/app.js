/**
 * Full-screen interactive TUI for Stream Save.
 *
 * Alternate-screen app with a queue panel, a details panel (format/quality/
 * chapter lists), an event log, and a key-binding status bar. Everything is
 * keyboard-driven; downloads run through the same job runner as the flag-driven
 * queue, so behaviour matches across both frontends.
 */

import path from 'node:path';

import {
  inspectSource,
  pickQuality,
  pickQualityFrom,
  pickSpotifyBitrate,
} from '../engine/source.js';
import { searchSources } from '../engine/search.js';
import { isPlaylistSource, listPlaylist } from '../engine/playlist.js';
import {
  buildPlaylistItems,
  entryUploader,
  filterEntryIndexes,
  formatEntryLine,
  parseIndexList,
  selectClause,
} from '../lib/playlist-select.js';
import {
  isAudioFormat,
  qualitiesForFormat,
} from '../lib/platforms.js';
import { formatDuration, formatSpeed } from '../engine/format.js';
import { parseChapterDescription } from '../lib/chapters.js';
import { canHandoffSource, telegramDeepLink } from '../lib/telegram.js';
import { copyToClipboard, openExternal } from './telegram.js';
import { createQueueJobRunner, safeNativeCheck, expandHome } from './jobs.js';
import {
  queueSlug,
  printQueueSummary,
  parseQueueEntries,
  prepareQueue,
} from './queue.js';
import { parseWhen, formatStamp, formatUntil } from './schedule.js';
import { buildPaletteResults } from './palette.js';
import {
  Screen,
  boxLines,
  scrollWindow,
  pad,
  truncate,
  visibleLength,
} from './screen.js';
import { paint, formatLabel, kindLabel } from './tui.js';

const STATUS_ICONS = {
  new: '○',
  inspecting: '◌',
  ready: '●',
  waiting: '◷',
  downloading: '▸',
  done: '✔',
  failed: '✖',
  cancelled: '–',
  skipped: '–',
};

const KEYBINDINGS = [
  '/          command palette: audio, video, best, 720, start, …',
  'Space      start the selected item (same as d)',
  'a          add a link or search across platforms',
  'd / Enter  download the selected item (arm it now)',
  'D          download every item now',
  'v          switch the selected item to video (mp4)',
  'm          switch the selected item to audio (mp3)',
  'f          focus the format list',
  's          schedule start/end time for the item',
  'o          edit the item output directory',
  'c          load YouTube chapters for the item',
  'T          select playlist/mix tracks (artist, title, regex, ranges)',
  't          send a YouTube link to @MegaSaverBot',
  'y          copy the item link to the clipboard',
  'x          remove the item from the queue',
  'r          retry a failed item',
  'p          pause / resume the queue dispatcher',
  'gg / G     jump to the first / last item',
  'Ctrl+d/u   page down / up in the focused list',
  'Tab        move focus: queue → format → quality → chapters',
  '↑ / ↓, j/k move in the focused list · Enter applies',
  '?          this help',
  'q / Ctrl+C quit and print the summary',
];

/**
 * @param {number} seconds
 */
function clock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad2 = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

/**
 * Default format/quality/bitrate for a freshly inspected source.
 * @param {object} source
 * @param {object} opts
 */
export function chooseDefaults(source, opts) {
  if (source.kind === 'spotify') {
    const format = opts.format || source.formats[0];
    const hasCookies = Boolean(opts.cookies);
    let bitrate = '128k';
    if (format === 'flac') {
      bitrate = 'auto';
    } else if (opts.bitrate) {
      bitrate = pickSpotifyBitrate(source, opts.bitrate, hasCookies)?.id || '128k';
    } else {
      const usable = (source.bitrates || []).filter(
        (b) => !b.requiresCookies || hasCookies,
      );
      if (usable.length) bitrate = usable[0].id;
    }
    return { format, qualityId: '', bitrate };
  }

  if (source.kind === 'youtube' || source.kind === 'youtube-playlist') {
    const format = opts.format || 'mp4';
    let qualityId = '';
    if (format !== 'mp3') {
      const quality = opts.quality
        ? pickQuality(source, opts.quality)
        : source.qualities[0];
      qualityId = quality?.id || 'best';
    }
    return { format, qualityId, bitrate: '' };
  }

  if (source.kind === 'platform' || source.kind === 'generic') {
    const format = opts.format || source.defaultFormat || source.formats[0];
    const qualities = qualitiesForFormat(source, format);
    if (isAudioFormat(format)) {
      return { format, qualityId: '', bitrate: '' };
    }
    const quality = opts.quality
      ? pickQualityFrom(qualities, opts.quality)
      : qualities[0];
    return { format, qualityId: quality?.id || '', bitrate: '' };
  }

  const format = opts.format || source.formats[0];
  const quality = opts.quality
    ? pickQuality(source, opts.quality)
    : source.qualities[0];
  return { format, qualityId: quality?.id || '', bitrate: '' };
}

/**
 * Human label for the selected quality id. HLS variants and page-resolved
 * media use the URL as their id, so never print the raw id.
 * @param {object} item
 */
export function selectedQualityLabel(item) {
  const id = String(item?.choice?.qualityId || '');
  if (!id) return '';
  const quality = item?.source?.qualities?.find(
    (candidate) => String(candidate.id) === id,
  );
  return quality?.label || id;
}

/**
 * @param {object} item
 */
export function choiceLabel(item) {
  const choice = item.choice;
  if (!choice) return '';
  const parts = [formatLabel(choice.format)];
  const audioOnly = ['mp3', 'm4a', 'opus', 'flac'].includes(choice.format);
  if (choice.qualityId && !audioOnly) parts.push(selectedQualityLabel(item));
  if (choice.bitrate && item.source?.kind === 'spotify') {
    parts.push(String(choice.bitrate));
  }
  return parts.join('·');
}

/**
 * @param {object} progress
 */
function progressText(progress) {
  if (!progress) return 'starting…';
  if (progress.phase === 'retry' && progress.message) {
    return `retry · ${truncate(progress.message, 56)}`;
  }
  const bits = [];
  if (Number.isFinite(Number(progress.percent)) && progress.percent > 0) {
    bits.push(`${Math.min(100, Math.round(progress.percent))}%`);
  }
  if (Number(progress.speedBps) > 0) bits.push(formatSpeed(progress.speedBps));
  if (Number(progress.fragCount) > 0) {
    bits.push(`frag ${Number(progress.fragIndex) || 0}/${progress.fragCount}`);
  }
  if (Number(progress.etaSeconds) > 0) {
    bits.push(`ETA ${formatDuration(progress.etaSeconds)}`);
  }
  if (progress.message && !bits.length) return progress.message;
  return bits.length ? `↓ ${bits.join(' · ')}` : '↓ downloading';
}

/**
 * One queue row.
 * @param {object} item
 * @param {number} width
 * @param {boolean} [selected] highlight the label of the selected row
 */
export function describeItem(item, width = 100, selected = false) {
  const icon = STATUS_ICONS[item.status] || '○';
  const tone =
    item.status === 'done'
      ? 'green'
      : item.status === 'failed'
        ? 'red'
        : item.status === 'downloading'
          ? 'amber'
          : 'dim';
  const slug = path.basename(item.outDir || `item-${item.id + 1}`);
  let main = `${String(item.id + 1).padStart(2, '0')} ${paint(tone, icon)} ${
    selected ? paint('amber', slug) : slug
  }`;
  if (item.chapter) main += ` · ⧗ ${item.chapter.title}`;
  if (item.playlistCount) main += ` · ${item.playlistCount} tracks`;
  const choice = choiceLabel(item);
  if (choice) main += ` · ${paint('dim', choice)}`;

  let status = '';
  const now = Date.now();
  if (item.status === 'downloading') status = progressText(item.progress);
  else if (item.status === 'inspecting') status = 'inspecting…';
  else if (item.status === 'new') status = 'queued';
  else if (item.start && item.start > now && ['ready', 'waiting'].includes(item.status)) {
    status = `at ${formatStamp(item.start)} (in ${formatUntil(item.start, now)})`;
  } else if (item.status === 'ready') {
    status = item.armed ? 'queued' : 'ready';
  } else if (item.status === 'failed') {
    status = item.error || 'failed';
  } else if (item.status === 'done') {
    const count = Number(item.result?.count) || 1;
    status = count > 1 ? `saved ${count} files` : `saved ${item.result?.filename || ''}`;
  } else if (item.status === 'cancelled') {
    status = item.error || 'cancelled';
  } else if (item.status === 'skipped') {
    status = item.error || 'skipped';
  }

  return truncate(`${main}  ${paint('dim', status)}`, width);
}

/**
 * Map TUI items onto the shared queue summary shape.
 * @param {Array<object>} items
 */
export function summarizeItems(items) {
  const results = items.map((item) => {
    const terminal = ['done', 'failed', 'cancelled', 'skipped'].includes(item.status);
    return {
      index: item.id,
      url: item.url,
      outDir: item.outDir,
      status: terminal ? item.status : 'skipped',
      error: terminal ? item.error : item.error || 'not started',
      path: item.result?.path || item.outDir,
      count: Number(item.result?.count) || 1,
      filename: item.result?.filename || '',
    };
  });
  const tally = { done: 0, failed: 0, skipped: 0, cancelled: 0 };
  for (const result of results) tally[result.status] += 1;
  return { results, tally };
}

/**
 * Run the interactive TUI. Resolves with the process exit code.
 * @param {object} opts parsed CLI options
 * @param {object} deps { native, fetchImpl, headers, signal }
 */
export async function runTuiApp(opts, { native, fetchImpl, headers, signal }) {
  const screen = new Screen();

  const jobsCap = Math.max(1, Number(opts.jobs) || 2);
  const endAtMs = opts.endAt ? parseWhen(opts.endAt) : 0;
  const globalStartMs = opts.startAt ? parseWhen(opts.startAt) : 0;
  const baseDir = path.resolve(expandHome(opts.outDir || '~/Downloads'));

  const items = [];
  const running = new Set();
  const log = [];
  let nextId = 0;
  let selected = 0;
  let focus = 'queue';
  let overlay = null;
  let paused = false;
  let stopping = false;
  let tickTimer = null;
  let renderTimer = null;
  let exitCode = 0;
  let finish = () => {};
  let nativeInfo = { available: false, spotdl: false, checking: true };
  let runJob = null;

  const cur = () => items[selected] || null;
  const baseName = (dir) => path.basename(dir || '');
  const logLine = (text) => {
    log.push(text);
    if (log.length > 200) log.shift();
    requestRender();
  };

  function requestRender() {
    if (!screen.active || renderTimer || stopping) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      render();
    }, 60);
  }

  function addItem(url, extra = {}) {
    const id = nextId++;
    const item = {
      id,
      url,
      outDir: extra.outDir || path.join(baseDir, queueSlug(url, id)),
      start: extra.start ?? globalStartMs,
      end: extra.end ?? 0,
      status: 'new',
      armed: Boolean(opts.yes),
      source: null,
      choice: null,
      chapters: [],
      chapter: extra.chapter || null,
      playlistEntries: null,
      playlistSelection: null,
      playlistCount: 0,
      playlistTitle: '',
      title: extra.title || '',
      selFormat: 0,
      selQuality: 0,
      selChapter: 0,
      progress: null,
      error: null,
      result: null,
      controller: null,
      windowEnded: false,
    };
    if (item.chapter) {
      item.choice = extra.choice || { format: 'mp4', qualityId: 'best', bitrate: '' };
      item.status = item.start && item.start > Date.now() ? 'waiting' : 'ready';
    } else {
      inspect(item);
    }
    items.push(item);
    selected = items.length - 1;
    requestRender();
    return item;
  }

  async function inspect(item) {
    item.status = 'inspecting';
    requestRender();
    try {
      const source = await inspectSource(item.url, {
        fetchImpl,
        headers,
        native,
        proxy: opts.proxy || '',
        cookiesFromBrowser: opts.cookiesFromBrowser || '',
        playerClient: opts.playerClient || '',
      });
      item.source = source;
      item.choice = chooseDefaults(source, opts);
      item.status = item.start && item.start > Date.now() ? 'waiting' : 'ready';
      logLine(`+ ${baseName(item.outDir)} · ${kindLabel(source)} detected`);
      if (source.kind === 'youtube' && opts.format !== 'mp3') {
        logLine(`  ${paint('dim', 'press c to load chapters for this video')}`);
      }
      if (isPlaylistSource(source)) {
        logLine(
          `  ${paint('dim', 'press T to pick tracks from this playlist/mix')}`,
        );
      }
    } catch (err) {
      item.status = 'failed';
      item.error = err?.message || String(err);
      logLine(`✖ ${baseName(item.outDir)} · ${item.error}`);
    }
    requestRender();
  }

  async function addFromInput(value) {
    const text = String(value || '').trim();
    if (!text) return;
    if (/^https?:\/\//i.test(text) || /^spotify:/i.test(text)) {
      addItem(text);
      return;
    }
    logLine(`searching “${text}”…`);
    try {
      const results = await searchSources(text, {
        native,
        limit: 5,
        includeAdult: opts.adult,
        signal,
      });
      if (!results.length) {
        logLine('search: no results');
        return;
      }
      for (const result of results) {
        addItem(result.url, { title: result.title });
      }
      logLine(
        `search: added ${results.length} result${results.length === 1 ? '' : 's'}`,
      );
    } catch (err) {
      logLine(`search failed: ${err?.message || err}`);
    }
  }

  async function loadChapters(item) {
    if (!item?.source || item.source.kind !== 'youtube') {
      logLine('chapters: select a single YouTube video first');
      return;
    }
    if (!nativeInfo.available) {
      logLine('chapters need the native bridge (yt-dlp) — run ./scripts/install-host.sh');
      return;
    }
    logLine('fetching chapters…');
    try {
      const meta = await native.metadata(
        {
        jobId: `tui-${item.id}-meta`,
        url: item.source.url,
        proxy: opts.proxy || '',
        cookiesFromBrowser: opts.cookiesFromBrowser || '',
        playerClient: opts.playerClient || '',
      },
        {},
      );
      item.title = meta.title || item.title;
      let chapters = (meta.chapters || [])
        .map((c) => ({
          start: Number(c.start) || 0,
          end: Number(c.end) || 0,
          title: String(c.title || '').trim(),
        }))
        .filter((c) => c.title && c.start >= 0);
      if (chapters.length < 2) {
        chapters = parseChapterDescription(meta.description || '', Number(meta.duration) || 0);
      }
      item.chapters = chapters;
      item.selChapter = 0;
      if (Number(meta.formatCount) === 0) {
        logLine('⚠ no downloadable formats for this video (region/rights block)');
      } else if (chapters.length) {
        logLine(`found ${chapters.length} chapters — Enter adds one to the queue`);
      } else {
        logLine('no chapters found for this video');
      }
    } catch (err) {
      logLine(`chapters failed: ${err?.message || err}`);
    }
    requestRender();
  }

  function enqueueChapter(item, index) {
    const chapter = item.chapters[index];
    if (!chapter) return;
    const child = addItem(item.url, {
      outDir: item.outDir,
      chapter: {
        title: chapter.title,
        start: chapter.start,
        end: chapter.end,
        index,
      },
      title: item.title,
      choice: { ...(item.choice || {}) },
    });
    child.armed = false;
    logLine(`+ chapter queued: ${chapter.title} (d to download)`);
    selected = items.length - 1;
  }

  function launch(item) {
    if (running.has(item) || stopping || !runJob) return;
    item.status = 'downloading';
    item.progress = null;
    item.error = null;
    item.result = null;
    item.windowEnded = false;
    item.controller = new AbortController();
    running.add(item);
    logLine(
      `▸ ${baseName(item.outDir)}${item.chapter ? ` · ${item.chapter.title}` : ''} started`,
    );
    const entry = {
      url: item.url,
      outDir: item.outDir,
      index: item.id,
      format: item.choice?.format,
      qualityId: item.choice?.qualityId,
      bitrate: item.choice?.bitrate,
      chapter: item.chapter,
      title: item.title,
      playlistItems: item.playlistSelection || '',
      ...(item.playlistSelection ? { playlist: true } : {}),
    };
    runJob(entry, {
      signal: item.controller.signal,
      onProgress: (progress) => {
        item.progress = progress;
        requestRender();
      },
    })
      .then((result) => {
        running.delete(item);
        item.controller = null;
        item.status = 'done';
        item.result = result;
        logLine(
          `✔ ${baseName(item.outDir)}${item.chapter ? ` · ${item.chapter.title}` : ''} saved`,
        );
        requestRender();
      })
      .catch((err) => {
        running.delete(item);
        item.controller = null;
        const message = err?.message || String(err);
        const cancelled =
          item.windowEnded ||
          stopping ||
          err?.name === 'AbortError' ||
          /cancelled|aborted/i.test(message);
        item.status = cancelled ? 'cancelled' : 'failed';
        item.error = cancelled
          ? item.windowEnded
            ? 'window ended'
            : 'cancelled'
          : message;
        logLine(`${cancelled ? '–' : '✖'} ${baseName(item.outDir)} ${item.error}`);
        requestRender();
      });
    requestRender();
  }

  function tick() {
    const now = Date.now();
    let changed = false;

    if (endAtMs && now >= endAtMs) {
      for (const item of running) {
        item.windowEnded = true;
        item.controller?.abort();
        changed = true;
      }
      for (const item of items) {
        if (['ready', 'waiting', 'new'].includes(item.status) && item.armed) {
          item.status = 'skipped';
          item.error = 'download window ended';
          item.armed = false;
          changed = true;
        }
      }
    } else if (!paused) {
      for (const item of running) {
        if (item.end && now >= item.end) {
          item.windowEnded = true;
          item.controller?.abort();
          changed = true;
        }
      }
      for (const item of items) {
        if (item.status === 'waiting' && (!item.start || item.start <= now)) {
          item.status = 'ready';
          changed = true;
        }
      }
      const launchable = items
        .filter(
          (it) =>
            it.armed &&
            it.status === 'ready' &&
            (!it.start || it.start <= now) &&
            (!it.end || now < it.end),
        )
        .sort((a, b) => (a.start || 0) - (b.start || 0) || a.id - b.id);
      while (launchable.length && running.size < jobsCap) {
        launch(launchable.shift());
        changed = true;
      }
    }

    if (changed || running.size) requestRender();
  }

  function quit() {
    if (stopping) return;
    stopping = true;
    for (const item of running) item.controller?.abort();
    if (tickTimer) clearInterval(tickTimer);
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = null;
    screen.exit();
    const summary = summarizeItems(items);
    printQueueSummary(summary, opts.json);
    exitCode = signal?.aborted ? 130 : summary.tally.failed > 0 ? 1 : 0;
    finish(exitCode);
  }

  function openInput(title, initial, onSubmit) {
    overlay = { type: 'input', title, value: initial || '', onSubmit };
    requestRender();
  }

  function openPalette() {
    overlay = { type: 'palette', value: '', sel: 0 };
    requestRender();
  }

  /**
   * @param {object} item
   * @param {object[]} entries
   * @returns {Set<number>}
   */
  function trackSelectionSet(item, entries) {
    const all = entries.map((_, index) => index + 1);
    if (!item.playlistSelection) return new Set(all);
    const parsed =
      parseIndexList(item.playlistSelection, entries.length) || [];
    return new Set(parsed.length ? parsed : all);
  }

  function visibleTrackRows() {
    if (!overlay || overlay.type !== 'tracks') return [];
    const entries = overlay.entries || [];
    return filterEntryIndexes(entries, overlay.filter).map(
      (index) => entries[index],
    );
  }

  async function openTrackSelector(item) {
    if (!item?.source) {
      logLine('wait for the link to finish inspecting');
      return;
    }
    if (!isPlaylistSource(item.source)) {
      logLine('this link is not a playlist or mix');
      return;
    }
    if (running.has(item)) {
      logLine('cannot change tracks while downloading');
      return;
    }

    const cached = item.playlistEntries;
    overlay = {
      type: 'tracks',
      item,
      entries: cached || [],
      selected: cached ? trackSelectionSet(item, cached) : new Set(),
      cursor: 0,
      filter: '',
      editingFilter: false,
      loading: !cached,
    };
    requestRender();
    if (cached) return;

    try {
      const playlist = await listPlaylist(item.source.url, {
        native,
        signal,
        proxy: opts.proxy || '',
        playerClient: opts.playerClient || '',
        cookiesFromBrowser: opts.cookiesFromBrowser || '',
        limit: opts.trackLimit || 500,
      });
      item.playlistEntries = playlist.entries;
      item.playlistTitle = playlist.title;
      logLine(
        `tracks: ${truncate(playlist.title || 'playlist', 50)} · ${playlist.entries.length}${playlist.truncated ? '+' : ''}`,
      );
      if (overlay?.type === 'tracks' && overlay.item === item) {
        overlay.entries = playlist.entries;
        overlay.selected = trackSelectionSet(item, playlist.entries);
        overlay.loading = false;
        requestRender();
      }
    } catch (err) {
      logLine(`✖ tracks: ${err?.message || err}`);
      if (overlay?.type === 'tracks' && overlay.item === item) overlay = null;
      requestRender();
    }
  }

  /**
   * Apply the overlay selection to the item. Returns false when empty.
   * @returns {boolean}
   */
  function applyTrackSelection() {
    const entries = overlay.entries || [];
    const indices = [...overlay.selected]
      .filter((index) => index >= 1 && index <= entries.length)
      .sort((a, b) => a - b);
    if (!indices.length) {
      logLine('tracks: select at least one entry');
      return false;
    }
    const item = overlay.item;
    item.playlistEntries = entries;
    item.playlistSelection = buildPlaylistItems(indices);
    item.playlistCount = indices.length;
    logLine(
      `tracks: ${indices.length}/${entries.length} selected for ${baseName(item.outDir)} — starting download`,
    );
    return true;
  }

  function trackOverlayKey(str, key) {
    if (overlay.loading) {
      if (key?.name === 'escape') {
        overlay = null;
        requestRender();
      }
      return;
    }

    if (overlay.editingFilter) {
      if (
        key?.name === 'return' ||
        key?.name === 'enter' ||
        key?.name === 'escape'
      ) {
        overlay.editingFilter = false;
        requestRender();
        return;
      }
      if (key?.name === 'backspace' || str === '\b' || str === '\x7f') {
        overlay.filter = overlay.filter.slice(0, -1);
        overlay.cursor = 0;
        requestRender();
        return;
      }
      if (str && str.length === 1 && str >= ' ' && !key?.ctrl && !key?.meta) {
        overlay.filter += str;
        overlay.cursor = 0;
        requestRender();
      }
      return;
    }

    const entries = overlay.entries || [];
    const rows = visibleTrackRows();
    const cursor = () =>
      Math.max(0, Math.min(overlay.cursor, Math.max(0, rows.length - 1)));
    overlay.cursor = cursor();
    const current = rows[overlay.cursor];

    if (key?.name === 'escape') {
      overlay = null;
      requestRender();
      return;
    }
    if (key?.name === 'return' || key?.name === 'enter') {
      if (applyTrackSelection()) {
        overlay = null;
        downloadSelected();
      }
      requestRender();
      return;
    }
    if (key?.name === 'up') {
      overlay.cursor = Math.max(0, overlay.cursor - 1);
      requestRender();
      return;
    }
    if (key?.name === 'down') {
      overlay.cursor = Math.min(rows.length - 1, overlay.cursor + 1);
      requestRender();
      return;
    }
    if (key?.ctrl && key.name === 'd') {
      overlay.cursor = Math.min(rows.length - 1, overlay.cursor + 10);
      requestRender();
      return;
    }
    if (key?.ctrl && key.name === 'u') {
      overlay.cursor = Math.max(0, overlay.cursor - 10);
      requestRender();
      return;
    }

    switch (str) {
      case 'j':
        overlay.cursor = Math.min(rows.length - 1, overlay.cursor + 1);
        break;
      case 'k':
        overlay.cursor = Math.max(0, overlay.cursor - 1);
        break;
      case 'g':
        overlay.cursor = 0;
        break;
      case 'G':
        overlay.cursor = Math.max(0, rows.length - 1);
        break;
      case ' ':
        if (current) {
          if (overlay.selected.has(current.index)) {
            overlay.selected.delete(current.index);
          } else {
            overlay.selected.add(current.index);
          }
        }
        break;
      case 'a':
        entries.forEach((entry) => overlay.selected.add(entry.index));
        logLine(`tracks: all ${entries.length} selected`);
        break;
      case 'n':
        overlay.selected.clear();
        break;
      case 'i':
        entries.forEach((entry) => {
          if (overlay.selected.has(entry.index)) {
            overlay.selected.delete(entry.index);
          } else {
            overlay.selected.add(entry.index);
          }
        });
        break;
      case 'A':
        rows.forEach((entry) => overlay.selected.add(entry.index));
        logLine(`tracks: selected ${rows.length} matching entries`);
        break;
      case 'N':
        rows.forEach((entry) => overlay.selected.delete(entry.index));
        break;
      case 'u': {
        const uploader = entryUploader(current);
        if (!uploader) {
          logLine('tracks: this entry has no artist name');
          break;
        }
        const result = selectClause(entries, `artist ${uploader}`);
        result.indices.forEach((index) => overlay.selected.add(index));
        logLine(
          `tracks: +${result.indices.length} from ${truncate(uploader, 30)}`,
        );
        break;
      }
      case 'f':
      case '/':
        overlay.editingFilter = true;
        break;
      default:
        break;
    }
    requestRender();
  }

  function setQualityByNumber(digits) {
    const item = cur();
    if (!item?.source) {
      logLine('wait for the link to finish inspecting');
      return;
    }
    const quality = (item.source.qualities || []).find((q) => {
      const text = `${q.id} ${q.label || ''}`.toLowerCase();
      return text.includes(String(digits));
    });
    if (!quality) {
      logLine(`no ${digits}p tier for ${baseName(item.outDir)}`);
      return;
    }
    if (AUDIO_FORMATS.includes(item.choice.format)) {
      item.choice.format = item.source.formats.includes('mp4')
        ? 'mp4'
        : item.source.formats[0];
    }
    item.choice.qualityId = quality.id;
    logLine(`quality → ${quality.label || quality.id}`);
    requestRender();
  }

  function yankSelected() {
    const item = cur();
    if (!item) return;
    const copied = copyToClipboard(item.url);
    logLine(
      copied
        ? `link copied: ${truncate(item.url, 60)}`
        : 'clipboard unavailable — link printed in the log below',
    );
    if (!copied) logLine(item.url);
    requestRender();
  }

  function runPaletteCommand(id) {
    switch (id) {
      case 'audio':
        setFormat(cur(), 'mp3');
        break;
      case 'video':
        setFormat(cur(), 'mp4');
        break;
      case 'best': {
        const item = cur();
        if (item?.source?.qualities?.length) {
          item.choice.qualityId = item.source.qualities[0].id;
          if (AUDIO_FORMATS.includes(item.choice.format) && item.source.formats.includes('mp4')) {
            item.choice.format = 'mp4';
          }
          logLine(`quality → ${item.source.qualities[0].label || item.choice.qualityId}`);
          requestRender();
        } else {
          logLine('this source has no quality tiers');
        }
        break;
      }
      case 'start':
        downloadSelected();
        break;
      case 'all':
        downloadAll();
        break;
      case 'pause':
        paused = !paused;
        logLine(paused ? '‖ dispatcher paused' : '▶ dispatcher running');
        break;
      case 'add':
        openInput('Link to add or search', '', addFromInput);
        break;
      case 'schedule':
        scheduleSelected();
        break;
      case 'chapters':
        loadChapters(cur());
        break;
      case 'tracks':
        openTrackSelector(cur());
        break;
      case 'telegram':
        telegramSelected();
        break;
      case 'remove':
        removeSelected();
        break;
      case 'retry':
        retrySelected();
        break;
      case 'yank':
        yankSelected();
        break;
      case 'help':
        overlay = { type: 'help' };
        break;
      case 'quit':
        quit();
        break;
      default:
        break;
    }
  }

  function applyPaletteResult(result) {
    if (!result) return;
    if (result.type === 'command') {
      runPaletteCommand(result.command.id);
    } else if (result.type === 'quality') {
      setQualityByNumber(result.value);
    } else if (result.type === 'item') {
      const index = items.indexOf(result.item);
      if (index !== -1) {
        selected = index;
        focus = 'queue';
        requestRender();
      }
    }
  }

  function scheduleSelected() {
    const item = cur();
    if (!item) return;
    openInput('Start at (HH:MM / YYYY-MM-DD HH:MM / +15m, empty = now)', '', (startValue) => {
      let start = 0;
      try {
        start = startValue.trim() ? parseWhen(startValue) : 0;
      } catch (err) {
        logLine(`✖ ${err.message}`);
        return;
      }
      openInput('End at (same formats, empty = no end)', '', (endValue) => {
        let end = 0;
        try {
          end = endValue.trim() ? parseWhen(endValue) : 0;
        } catch (err) {
          logLine(`✖ ${err.message}`);
          return;
        }
        item.start = start;
        item.end = end;
        if (['ready', 'waiting', 'failed'].includes(item.status)) {
          item.status = start && start > Date.now() ? 'waiting' : 'ready';
        }
        item.armed = true;
        item.error = null;
        logLine(
          `◷ ${baseName(item.outDir)} scheduled: start ${
            start ? formatStamp(start) : 'now'
          }${end ? ` · end ${formatStamp(end)}` : ''}`,
        );
        requestRender();
      });
    });
  }

  function downloadSelected() {
    const item = cur();
    if (!item) return;
    if (item.status === 'downloading' || item.status === 'done') {
      logLine(`${baseName(item.outDir)} is already ${item.status}`);
      return;
    }
    item.armed = true;
    item.start = 0;
    if (item.status === 'failed' || item.status === 'cancelled' || item.status === 'skipped') {
      item.status = 'ready';
      item.error = null;
    }
    requestRender();
  }

  const AUDIO_FORMATS = ['mp3', 'm4a', 'opus', 'flac'];

  function setFormat(item, format) {
    if (!item?.source) {
      logLine('wait for the link to finish inspecting');
      return;
    }
    if (!item.source.formats?.includes(format)) {
      logLine(`${baseName(item.outDir)} has no ${formatLabel(format)} option`);
      return;
    }
    item.choice.format = format;
    if (AUDIO_FORMATS.includes(format)) {
      item.choice.qualityId = '';
    } else if (!item.choice.qualityId) {
      item.choice.qualityId = item.source.qualities[0]?.id || 'best';
    }
    logLine(
      `${baseName(item.outDir)} → ${formatLabel(format)}${
        item.choice.qualityId
          ? ` · ${selectedQualityLabel(item)}`
          : ' · audio'
      }`,
    );
    requestRender();
  }

  function focusFormatList() {
    const item = cur();
    if (item?.source?.formats?.length) {
      focus = 'format';
      requestRender();
    }
  }

  function downloadAll() {
    for (const item of items) {
      if (['downloading', 'done'].includes(item.status)) continue;
      item.armed = true;
      item.start = 0;
      if (['failed', 'cancelled', 'skipped'].includes(item.status)) {
        item.status = 'ready';
        item.error = null;
      }
    }
    logLine('▸ all items armed');
    requestRender();
  }

  function removeSelected() {
    const item = cur();
    if (!item) return;
    if (running.has(item)) {
      item.controller?.abort();
      logLine(`– ${baseName(item.outDir)} cancelled and removed`);
    } else {
      logLine(`– ${baseName(item.outDir)} removed`);
    }
    items.splice(items.indexOf(item), 1);
    if (selected >= items.length) selected = Math.max(0, items.length - 1);
    requestRender();
  }

  function retrySelected() {
    const item = cur();
    if (!item || item.status !== 'failed') {
      logLine('retry: select a failed item');
      return;
    }
    item.status = 'ready';
    item.error = null;
    item.armed = true;
    requestRender();
  }

  function telegramSelected() {
    const item = cur();
    if (!item?.source) {
      logLine('telegram: wait for the link to be inspected');
      return;
    }
    if (!canHandoffSource(item.source)) {
      logLine('telegram: only YouTube video/playlist links can be handed off');
      return;
    }
    const deepLink = telegramDeepLink(item.source.url);
    const copied = copyToClipboard(item.source.url);
    const opened = openExternal(deepLink);
    logLine(
      `→ @MegaSaverBot ${copied ? 'link copied' : 'link ready'} · ${
        opened ? 'Telegram opened' : `open ${deepLink}`
      }`,
    );
    requestRender();
  }

  function move(dir) {
    const clamp = (v, max) => Math.max(0, Math.min(v, max));
    if (focus === 'queue') {
      if (!items.length) return;
      selected = clamp(selected + dir, items.length - 1);
    } else {
      const item = cur();
      if (!item) return;
      if (focus === 'format' && item.source?.formats?.length) {
        item.selFormat = clamp(item.selFormat + dir, item.source.formats.length - 1);
      } else if (focus === 'quality' && item.source?.qualities?.length) {
        item.selQuality = clamp(item.selQuality + dir, item.source.qualities.length - 1);
      } else if (focus === 'chapters' && item.chapters.length) {
        item.selChapter = clamp(item.selChapter + dir, item.chapters.length - 1);
      }
    }
    requestRender();
  }

  let pendingG = 0;

  function jumpTo(index) {
    const item = cur();
    if (focus === 'queue') {
      selected = index < 0 ? Math.max(0, items.length - 1) : 0;
    } else if (focus === 'format' && item?.source?.formats?.length) {
      item.selFormat = index < 0 ? item.source.formats.length - 1 : 0;
    } else if (focus === 'quality' && item.source?.qualities?.length) {
      item.selQuality = index < 0 ? item.source.qualities.length - 1 : 0;
    } else if (focus === 'chapters' && item?.chapters?.length) {
      item.selChapter = index < 0 ? item.chapters.length - 1 : 0;
    }
    requestRender();
  }

  const FOCUS_ORDER = ['queue', 'format', 'quality', 'chapters'];

  function cycleFocus() {
    const item = cur();
    let i = FOCUS_ORDER.indexOf(focus);
    for (let step = 0; step < FOCUS_ORDER.length; step += 1) {
      i = (i + 1) % FOCUS_ORDER.length;
      const candidate = FOCUS_ORDER[i];
      if (candidate === 'queue') break;
      if (candidate === 'format' && item?.source?.formats?.length) break;
      if (candidate === 'quality' && item?.source?.qualities?.length) break;
      if (candidate === 'chapters' && item?.chapters?.length) break;
    }
    focus = FOCUS_ORDER[i];
    requestRender();
  }

  function activate() {
    const item = cur();
    if (focus === 'queue') {
      downloadSelected();
      return;
    }
    if (!item) return;
    if (focus === 'format' && item.source?.formats?.length) {
      const format = item.source.formats[item.selFormat];
      item.choice.format = format;
      if (['mp3', 'm4a', 'opus', 'flac'].includes(format)) item.choice.qualityId = '';
      logLine(`format → ${formatLabel(format)}`);
    } else if (focus === 'quality' && item.source?.qualities?.length) {
      item.choice.qualityId = item.source.qualities[item.selQuality].id;
      logLine(`quality → ${selectedQualityLabel(item)}`);
    } else if (focus === 'chapters' && item.chapters.length) {
      enqueueChapter(item, item.selChapter);
    }
    requestRender();
  }

  function overlayKey(str, key) {
    if (overlay.type === 'tracks') {
      trackOverlayKey(str, key);
      return;
    }
    if (overlay.type === 'help') {
      if (
        ['escape', 'q', 'return', 'enter'].includes(key?.name) ||
        str === 'q' ||
        str === '?'
      ) {
        overlay = null;
        requestRender();
      }
      return;
    }
    if (overlay.type === 'palette') {
      const results = buildPaletteResults(overlay.value, items);
      if (key?.name === 'escape') {
        overlay = null;
        requestRender();
        return;
      }
      if (key?.name === 'return' || key?.name === 'enter') {
        const result = results[overlay.sel] || results[0];
        overlay = null;
        applyPaletteResult(result);
        requestRender();
        return;
      }
      if (key?.name === 'up') {
        overlay.sel = Math.max(0, overlay.sel - 1);
        requestRender();
        return;
      }
      if (key?.name === 'down') {
        overlay.sel = Math.min(Math.max(0, results.length - 1), overlay.sel + 1);
        requestRender();
        return;
      }
      if (key?.name === 'backspace' || str === '\b' || str === '\x7f') {
        overlay.value = overlay.value.slice(0, -1);
        overlay.sel = 0;
        requestRender();
        return;
      }
      if (str && str.length === 1 && str >= ' ' && !key?.ctrl && !key?.meta) {
        overlay.value += str;
        overlay.sel = 0;
        requestRender();
      }
      return;
    }
    if (key?.name === 'escape') {
      overlay = null;
      requestRender();
      return;
    }
    if (key?.name === 'return' || key?.name === 'enter') {
      const { value, onSubmit } = overlay;
      overlay = null;
      onSubmit(value);
      requestRender();
      return;
    }
    if (key?.name === 'backspace' || str === '\b' || str === '\x7f') {
      overlay.value = overlay.value.slice(0, -1);
      requestRender();
      return;
    }
    if (str && str.length === 1 && str >= ' ' && !key?.ctrl && !key?.meta) {
      overlay.value += str;
      requestRender();
    }
  }

  function onKey(str, key) {
    if (overlay) {
      overlayKey(str, key);
      return;
    }
    if (key?.name === '_resize') {
      render();
      return;
    }
    if (key?.ctrl && key.name === 'c') {
      quit();
      return;
    }
    if (key?.ctrl && key.name === 'd') {
      move(10);
      return;
    }
    if (key?.ctrl && key.name === 'u') {
      move(-10);
      return;
    }
    switch (key?.name) {
      case 'up':
        move(-1);
        return;
      case 'down':
        move(1);
        return;
      case 'tab':
        cycleFocus();
        return;
      case 'return':
      case 'enter':
        activate();
        return;
      case 'escape':
        if (focus !== 'queue') {
          focus = 'queue';
          requestRender();
        }
        return;
      default:
        break;
    }
    switch (str) {
      case 'k':
        move(-1);
        break;
      case 'j':
        move(1);
        break;
      case ' ':
        downloadSelected();
        break;
      case '/':
        openPalette();
        break;
      case 'g':
        if (Date.now() - pendingG < 500) {
          jumpTo(0);
          pendingG = 0;
        } else {
          pendingG = Date.now();
        }
        break;
      case 'G':
        jumpTo(-1);
        break;
      case 'y':
        yankSelected();
        break;
      case 'q':
        quit();
        break;
      case '?':
        overlay = { type: 'help' };
        requestRender();
        break;
      case 'a':
        openInput('Link to add or search', '', addFromInput);
        break;
      case 'd':
        downloadSelected();
        break;
      case 'D':
        downloadAll();
        break;
      case 'v':
        setFormat(cur(), 'mp4');
        break;
      case 'm':
        setFormat(cur(), 'mp3');
        break;
      case 'f':
        focusFormatList();
        break;
      case 's':
        scheduleSelected();
        break;
      case 'o': {
        const item = cur();
        if (!item) break;
        if (running.has(item)) {
          logLine('cannot change the directory while downloading');
          break;
        }
        openInput('Output directory', item.outDir, (value) => {
          const next = String(value || '').trim();
          if (next) {
            item.outDir = path.resolve(expandHome(next));
            logLine(`→ ${item.outDir}`);
          }
          requestRender();
        });
        break;
      }
      case 'c':
        loadChapters(cur());
        break;
      case 'T':
        openTrackSelector(cur());
        break;
      case 't':
        telegramSelected();
        break;
      case 'x':
        removeSelected();
        break;
      case 'r':
        retrySelected();
        break;
      case 'p':
        paused = !paused;
        logLine(paused ? '‖ dispatcher paused' : '▶ dispatcher running');
        requestRender();
        break;
      default:
        break;
    }
  }

  function detailLines(width, maxRows) {
    const item = cur();
    if (!item) return [paint('dim', 'no items yet — press a to add a link')];
    const rows = [];
    const choice = item.choice || { format: '', qualityId: '', bitrate: '' };
    const audioOnly = AUDIO_FORMATS.includes(choice.format);

    rows.push(
      item.source
        ? `${kindLabel(item.source)} · ${truncate(item.source.title || item.url, width)}`
        : paint('dim', 'inspecting link…'),
    );
    rows.push(paint('dim', truncate(item.url, width)));
    rows.push(`→ ${truncate(item.outDir, width)}`);
    rows.push(
      paint(
        'dim',
        `start ${item.start ? formatStamp(item.start) : 'now'} · end ${
          item.end ? formatStamp(item.end) : '—'
        }${item.armed ? '' : ' · not armed (d to arm)'}`,
      ),
    );
    const choiceParts = [`format ${formatLabel(choice.format) || '—'}`];
    if (!audioOnly && choice.qualityId) {
      choiceParts.push(`quality ${selectedQualityLabel(item)}`);
    }
    if (choice.bitrate && item.source?.kind === 'spotify') choiceParts.push(choice.bitrate);
    rows.push(choiceParts.join(' · '));
    rows.push(
      paint(
        'dim',
        'Tab focus lists · ↑↓/jk move · Enter apply · v video · m audio',
      ),
    );
    rows.push('');

    const listRows = Math.max(2, maxRows - 10);
    const colW = Math.max(14, Math.floor(width / 2) - 2);
    const fmtCol = [];
    const qualCol = [];

    if (item.source?.formats?.length) {
      fmtCol.push(
        focus === 'format'
          ? paint('amber', '▸ FORMAT ◂  (Enter applies)')
          : paint('dim', 'FORMAT'),
      );
      const { offset, count } = scrollWindow(item.source.formats.length, item.selFormat, listRows);
      item.source.formats.slice(offset, offset + count).forEach((format, i) => {
        const index = offset + i;
        const cursor = focus === 'format' && index === item.selFormat ? '▸' : ' ';
        const mark = choice.format === format ? '●' : ' ';
        const line = `${cursor}${mark} ${formatLabel(format)}`;
        fmtCol.push(
          focus === 'format' && index === item.selFormat ? paint('amber', line) : line,
        );
      });
    }
    if (item.source?.qualities?.length) {
      if (audioOnly) {
        qualCol.push(paint('dim', 'QUALITY'));
        qualCol.push(paint('dim', '(audio format — no tiers)'));
      } else {
        qualCol.push(
          focus === 'quality'
            ? paint('amber', '▸ QUALITY ◂  (Enter applies)')
            : paint('dim', 'QUALITY'),
        );
        const { offset, count } = scrollWindow(item.source.qualities.length, item.selQuality, listRows);
        item.source.qualities.slice(offset, offset + count).forEach((quality, i) => {
          const index = offset + i;
          const cursor = focus === 'quality' && index === item.selQuality ? '▸' : ' ';
          const mark = choice.qualityId === quality.id ? '●' : ' ';
          const line = `${cursor}${mark} ${quality.label}${quality.detail ? ` ${quality.detail}` : ''}`;
          qualCol.push(
            focus === 'quality' && index === item.selQuality ? paint('amber', line) : line,
          );
        });
      }
    }
    const zipRows = Math.max(fmtCol.length, qualCol.length);
    for (let i = 0; i < zipRows; i += 1) {
      rows.push(`${pad(fmtCol[i] || '', colW)}${qualCol[i] || ''}`);
    }

    rows.push('');
    if (item.chapters.length) {
      rows.push(
        focus === 'chapters'
          ? paint('amber', '▸ CHAPTERS ◂  (Enter queues one)')
          : paint('dim', 'CHAPTERS'),
      );
      const room = Math.max(1, maxRows - rows.length);
      const { offset, count } = scrollWindow(item.chapters.length, item.selChapter, room);
      for (let i = offset; i < offset + count; i += 1) {
        const chapter = item.chapters[i];
        const cursor = focus === 'chapters' && i === item.selChapter ? '▸' : ' ';
        const mark = item.chapter?.title === chapter.title ? '●' : ' ';
        const line = `${cursor}${mark} ${clock(chapter.start)} ${truncate(chapter.title, width - 12)}`;
        rows.push(
          focus === 'chapters' && i === item.selChapter ? paint('amber', line) : line,
        );
      }
    } else {
      rows.push(paint('dim', 'chapters: press c to load (YouTube videos)'));
    }
    return rows;
  }

  function hintKeys() {
    if (focus === 'format' || focus === 'quality') {
      return '↑↓/jk move · Enter apply · v video · m audio · Tab next · Esc back';
    }
    if (focus === 'chapters') {
      return '↑↓/jk move · Enter queue chapter · Tab next · Esc back';
    }
    return 'a add · d start · / commands · s sched · ? keys · q quit';
  }

  function statusBar(width) {
    const leftRaw = `◼ ${running.size}/${items.length} · ${jobsCap} jobs${
      paused ? ' · paused' : ''
    } · yt-dlp ${
      nativeInfo.checking ? '…' : nativeInfo.available ? '✓' : '✕'
    } · spotDL ${nativeInfo.checking ? '…' : nativeInfo.spotdl ? '✓' : '✕'}${
      endAtMs ? ` · ends ${formatStamp(endAtMs)}` : ''
    }`;
    const keysRaw = hintKeys();
    const left = paint(
      'dim',
      truncate(leftRaw, Math.max(8, width - keysRaw.length - 2)),
    );
    const gap = Math.max(1, width - visibleLength(left) - keysRaw.length);
    return `${left}${' '.repeat(gap)}${paint('amber', keysRaw)}`;
  }

  function centered(lines, width, height, title = 'Stream Save') {
    const boxW = Math.min(
      Math.max(...lines.map((l) => visibleLength(l))) + 4,
      width - 2,
    );
    const boxH = Math.min(lines.length + 2, height - 1);
    const block = boxLines({ title, lines, width: boxW, height: boxH, focused: true });
    const leftPad = ' '.repeat(Math.max(0, Math.floor((width - boxW) / 2)));
    const topPad = Math.max(0, Math.floor((height - boxH) / 2));
    const out = [];
    for (let i = 0; i < topPad; i += 1) out.push('');
    for (const row of block) out.push(`${leftPad}${row}`);
    return out;
  }

  function render() {
    if (!screen.active) return;
    const W = screen.width;
    const H = screen.height;
    if (overlay?.type === 'tracks') {
      const entries = overlay.entries || [];
      const rows = visibleTrackRows();
      overlay.cursor = Math.max(
        0,
        Math.min(overlay.cursor, Math.max(0, rows.length - 1)),
      );
      const lines = [];
      if (overlay.loading) {
        lines.push(paint('dim', 'loading playlist tracks…'));
      } else {
        lines.push(
          `${paint('amber', `${overlay.selected.size}/${entries.length} selected`)}${
            overlay.filter
              ? ` · filter “${truncate(overlay.filter, 36)}”`
              : ''
          }`,
        );
        lines.push(
          overlay.editingFilter
            ? `filter> ${overlay.filter}█`
            : paint(
                'dim',
                'Space toggle · a all · n none · i invert · u same artist · f filter · A/N filtered · Enter download · Esc close',
              ),
        );
        const maxRows = Math.max(6, Math.min(14, H - 12));
        const { offset, count } = scrollWindow(
          rows.length,
          overlay.cursor,
          maxRows,
        );
        if (!rows.length) {
          lines.push(paint('dim', 'no entries match the filter'));
        }
        for (let i = offset; i < offset + count; i += 1) {
          const entry = rows[i];
          const mark = overlay.selected.has(entry.index) ? '[x]' : '[ ]';
          const pointer = i === overlay.cursor ? '▸' : ' ';
          const line = `${pointer}${mark} ${formatEntryLine(
            entry,
            Math.min(W - 10, 110),
          )}`;
          lines.push(i === overlay.cursor ? paint('amber', line) : line);
        }
        if (rows.length > count) {
          lines.push(
            paint('dim', `… ${rows.length - count} more (j/k to scroll)`),
          );
        }
      }
      screen.frame(
        centered(
          lines,
          W,
          H,
          `tracks · ${truncate(
            overlay.item?.source?.title || overlay.item?.playlistTitle || 'playlist',
            40,
          )}`,
        ).join('\n'),
      );
      return;
    }
    if (overlay?.type === 'help') {
      screen.frame(centered(KEYBINDINGS, W, H).join('\n'));
      return;
    }
    if (overlay?.type === 'palette') {
      const results = buildPaletteResults(overlay.value, items);
      const rows = [
        `> ${overlay.value}█`,
        '',
        ...results.map((result, i) => {
          const cursor = i === overlay.sel ? '▸' : ' ';
          const text = `${cursor} ${String(result.label || '').padEnd(14)} ${paint(
            'dim',
            result.desc || '',
          )}`;
          return i === overlay.sel ? paint('amber', text) : text;
        }),
        '',
        paint('dim', 'Enter run · ↑↓ select · Esc close'),
      ];
      screen.frame(centered(rows, W, H, 'commands (/)').join('\n'));
      return;
    }
    if (overlay?.type === 'input') {
      const lines = [
        paint('dim', 'Enter confirms · Esc cancels'),
        '',
        `> ${overlay.value}█`,
      ];
      screen.frame(centered(lines, W, H, overlay.title).join('\n'));
      return;
    }
    if (H < 12 || W < 48) {
      screen.frame(paint('dim', 'terminal too small for the TUI — widen the window'));
      return;
    }

    const content = Math.min(W - 2, 116);
    const gutter = ' '.repeat(Math.max(0, Math.floor((W - content) / 2)));
    const logRows = Math.min(6, Math.max(3, H - 14));
    const rest = H - logRows - 1;
    const queueH = Math.min(
      Math.max(items.length + 2, 4),
      Math.max(4, Math.floor(rest * 0.42)),
    );
    const detailH = Math.max(5, rest - queueH);

    const qLines = [];
    if (!items.length) {
      qLines.push(paint('dim', 'queue empty — press a to add a link'));
    } else {
      const { offset, count } = scrollWindow(items.length, selected, queueH - 2);
      for (let i = offset; i < offset + count; i += 1) {
        const cursor = i === selected && focus === 'queue' ? '▸' : ' ';
        qLines.push(
          `${cursor}${describeItem(items[i], content - 6, i === selected && focus === 'queue')}`,
        );
      }
      if (items.length > count) {
        qLines.push(paint('dim', `  … ${items.length - count} more (j/k to scroll)`));
      }
    }

    const shown = log.slice(-Math.max(1, logRows - 2));
    const lines = [
      ...boxLines({
        title: `queue · ${running.size} running`,
        lines: qLines,
        width: content,
        height: queueH,
        focused: focus === 'queue',
      }),
      ...boxLines({
        title: `details · focus: ${focus} (Tab)`,
        lines: detailLines(content - 2, detailH - 2),
        width: content,
        height: detailH,
        focused: focus !== 'queue',
      }),
      ...boxLines({
        title: 'log',
        lines: shown,
        width: content,
        height: logRows,
      }),
    ];
    lines.push(statusBar(content));

    screen.frame(lines.map((l) => `${gutter}${l}`).join('\n'));
  }

  return new Promise((resolve) => {
    finish = (code) => {
      exitCode = code;
      resolve(code);
    };
    screen.keyHandler = onKey;
    screen.enter();
    signal?.addEventListener('abort', () => quit(), { once: true });

    logLine('checking native tools…');
    render();

    (async () => {
      nativeInfo = await safeNativeCheck(native);
      if (stopping) return;
      runJob = createQueueJobRunner({ opts, native, fetchImpl, headers, nativeInfo });
      logLine(
        `native tools ready · yt-dlp ${nativeInfo.available ? '✓' : '✕'} · spotDL ${
          nativeInfo.spotdl ? '✓' : '✕'
        }${nativeInfo.spotdlVersion ? ` · ${nativeInfo.spotdlVersion}` : ''}`,
      );

      if (opts.queue || opts.urls.length) {
        const entries = parseQueueEntries({ urls: opts.urls, queueFile: opts.queue });
        const prepared = prepareQueue(entries, {
          baseDir,
          startAt: globalStartMs,
          endAt: endAtMs,
        });
        for (const entry of prepared) {
          addItem(entry.url, {
            outDir: entry.outDir,
            start: entry.start,
            end: entry.end,
          });
        }
        logLine(
          `seeded ${prepared.length} item${prepared.length === 1 ? '' : 's'} from the command line`,
        );
      } else {
        logLine('press a to add a link, ? for key bindings');
        if (!overlay) {
          openInput('Link to add', '', (value) => {
            const url = String(value || '').trim();
            if (url) addItem(url);
          });
        }
      }

      tickTimer = setInterval(tick, 250);
      requestRender();
    })();
  });
}
