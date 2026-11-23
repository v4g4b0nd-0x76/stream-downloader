/**
 * Persistent download / detection / proxy settings.
 */

import { browser } from './browser.js';

export const SETTINGS_KEY = 'streamSaveSettings';

/** @typedef {{
 *   concurrency: number,
 *   maxParallelDownloads: number,
 *   retries: number,
 *   defaultFormat: 'auto'|'mp4'|'ts',
 *   saveAs: boolean,
 *   preferHighestQuality: boolean,
 *   downloadPlaylist: boolean,
 *   smartDetection: boolean,
 *   scanDom: boolean,
 *   minProgressiveBytes: number,
 *   maxLiveSeconds: number,
 *   filenameTemplate: string,
 *   spotifyCookieFile: string,
 *   spotifyUserAuth: boolean,
 *   proxy: {
 *     enabled: boolean,
 *     scheme: 'socks5'|'socks4'|'http'|'https',
 *     host: string,
 *     port: number,
 *     username: string,
 *     password: string,
 *     bypassList: string,
 *     proxyDns: boolean,
 *   }
 * }} Settings */

/** @type {Settings} */
export const DEFAULT_SETTINGS = Object.freeze({
  concurrency: 6,
  maxParallelDownloads: 2,
  retries: 3,
  defaultFormat: 'auto',
  saveAs: true,
  preferHighestQuality: true,
  downloadPlaylist: false,
  useYtDlp: true,
  smartDetection: true,
  scanDom: true,
  minProgressiveBytes: 256 * 1024,
  maxLiveSeconds: 3600,
  filenameTemplate: '{title}',
  spotifyCookieFile: '',
  spotifyUserAuth: false,
  proxy: Object.freeze({
    enabled: false,
    scheme: 'socks5',
    host: '127.0.0.1',
    port: 1080,
    username: '',
    password: '',
    bypassList: 'localhost, 127.0.0.1, <local>',
    proxyDns: true,
  }),
});

/**
 * @param {Partial<Settings>} [partial]
 * @returns {Settings}
 */
export function mergeSettings(partial = {}) {
  const proxy = {
    ...DEFAULT_SETTINGS.proxy,
    ...(partial.proxy || {}),
  };
  return {
    ...DEFAULT_SETTINGS,
    ...partial,
    proxy,
    concurrency: clampInt(partial.concurrency ?? DEFAULT_SETTINGS.concurrency, 1, 16),
    maxParallelDownloads: clampInt(
      partial.maxParallelDownloads ?? DEFAULT_SETTINGS.maxParallelDownloads,
      1,
      8,
    ),
    retries: clampInt(partial.retries ?? DEFAULT_SETTINGS.retries, 0, 8),
    minProgressiveBytes: clampInt(
      partial.minProgressiveBytes ?? DEFAULT_SETTINGS.minProgressiveBytes,
      0,
      50 * 1024 * 1024,
    ),
    maxLiveSeconds: clampInt(
      partial.maxLiveSeconds ?? DEFAULT_SETTINGS.maxLiveSeconds,
      30,
      24 * 3600,
    ),
    defaultFormat: ['auto', 'mp4', 'ts', 'mp3', 'm4a'].includes(partial.defaultFormat)
      ? partial.defaultFormat
      : DEFAULT_SETTINGS.defaultFormat,
    useYtDlp: partial.useYtDlp !== undefined ? !!partial.useYtDlp : DEFAULT_SETTINGS.useYtDlp,
    downloadPlaylist:
      partial.downloadPlaylist !== undefined
        ? !!partial.downloadPlaylist
        : DEFAULT_SETTINGS.downloadPlaylist,
  };
}

/**
 * @returns {Promise<Settings>}
 */
export async function loadSettings() {
  try {
    if (!browser?.storage?.local) return mergeSettings();
    const data = await browser.storage.local.get(SETTINGS_KEY);
    return mergeSettings(data[SETTINGS_KEY] || {});
  } catch {
    return mergeSettings();
  }
}

/**
 * @param {Partial<Settings>} partial
 * @returns {Promise<Settings>}
 */
export async function saveSettings(partial) {
  const current = await loadSettings();
  const next = mergeSettings({
    ...current,
    ...partial,
    proxy: { ...current.proxy, ...(partial.proxy || {}) },
  });
  if (browser?.storage?.local) {
    await browser.storage.local.set({ [SETTINGS_KEY]: next });
  }
  return next;
}

/**
 * Build a download filename from a template.
 * Tokens: {title}, {host}, {date}, {time}, {ext}
 * @param {string} template
 * @param {{ title?: string, url?: string, ext?: string }} ctx
 */
export function applyFilenameTemplate(template, ctx = {}) {
  let title =
    (ctx.title || 'video')
      .replace(/[^\w.\-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'video';
  let host = 'video';
  try {
    if (ctx.url) {
      host =
        new URL(ctx.url).hostname
          .replace(/[^\w.\-]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'video';
    }
  } catch {
    // ignore
  }
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const time = now.toISOString().slice(11, 19).replace(/:/g, '');
  const ext = (ctx.ext || 'mp4').replace(/^\./, '');

  const raw = (template || '{title}')
    .replaceAll('{title}', title)
    .replaceAll('{host}', host)
    .replaceAll('{date}', date)
    .replaceAll('{time}', time)
    .replaceAll('{ext}', ext);

  const cleaned = raw.replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  const base = cleaned || 'video';
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
}

function clampInt(n, min, max) {
  const v = Number.parseInt(String(n), 10);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

export default {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  mergeSettings,
  applyFilenameTemplate,
};
