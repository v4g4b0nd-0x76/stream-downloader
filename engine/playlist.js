/**
 * Playlist/mix listing for the CLI and TUI.
 */

import {
  buildPlaylistItems,
  evaluateExpression,
} from '../lib/playlist-select.js';

/**
 * Whether a source supports track selection (a playlist or a mix).
 *
 * @param {object} source
 * @returns {boolean}
 */
export function isPlaylistSource(source) {
  if (!source) return false;
  if (source.kind === 'youtube-playlist') return true;
  if (
    source.kind === 'youtube' &&
    (source.hasPlaylist || source.playlistId)
  ) {
    return true;
  }
  return source.playlist === true;
}

/**
 * @param {object[]} [rows]
 * @returns {object[]}
 */
export function normalizePlaylistEntries(rows = []) {
  const entries = [];
  for (const row of rows) {
    if (!row) continue;
    entries.push({
      index: entries.length + 1,
      id: String(row.id || ''),
      title: String(row.title || '').trim() || `Track ${entries.length + 1}`,
      uploader: String(row.uploader || row.channel || row.artist || '').trim(),
      duration: Number(row.duration) || 0,
      url: String(row.url || '').trim(),
    });
  }
  return entries;
}

/**
 * @param {string} url
 * @param {object} options
 * @param {object} options.native
 * @param {AbortSignal} [options.signal]
 * @param {string} [options.proxy]
 * @param {string} [options.playerClient]
 * @param {string} [options.cookiesFromBrowser]
 * @param {number} [options.limit]
 * @returns {Promise<{ title: string, total: number, truncated: boolean, entries: object[] }>}
 */
export async function listPlaylist(url, options = {}) {
  const { native, signal, limit = 500 } = options;
  if (!native?.listPlaylist) {
    throw new Error(
      'Listing playlist tracks needs the native bridge (yt-dlp). Install yt-dlp and re-run ./scripts/install-host.sh.',
    );
  }
  const response = await native.listPlaylist(
    {
      url,
      limit,
      proxy: options.proxy || '',
      playerClient: options.playerClient || '',
      cookiesFromBrowser: options.cookiesFromBrowser || '',
    },
    { signal, timeoutMs: 200_000 },
  );
  const entries = normalizePlaylistEntries(response?.entries || []);
  const total = Number(response?.total) || entries.length;
  return {
    title: String(response?.title || ''),
    total,
    truncated: Boolean(response?.truncated || total > entries.length),
    entries,
  };
}

export { buildPlaylistItems, evaluateExpression };

export default {
  listPlaylist,
  normalizePlaylistEntries,
  isPlaylistSource,
};
