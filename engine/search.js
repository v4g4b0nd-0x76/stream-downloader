/**
 * Cross-platform link search.
 *
 * The native host resolves each target (YouTube/SoundCloud search prefixes and
 * site search URLs) with yt-dlp's flat-playlist JSON, so results can be fed
 * straight back into inspectSource() and the normal download flow.
 */

import { searchTargets } from '../lib/platforms.js';

/**
 * Normalize host search output into stable result objects.
 *
 * @param {object} payload
 * @returns {object[]}
 */
export function normalizeSearchResults(payload = {}) {
  const rows = Array.isArray(payload?.results) ? payload.results : [];
  const seen = new Set();
  const results = [];

  for (const row of rows) {
    if (!row) continue;
    const url = String(row.url || '').trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const key = url.replace(/[?#].*$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      url,
      title: String(row.title || '').trim() || url,
      platform: String(row.source || row.extractor || '').toLowerCase(),
      platformLabel: String(
        row.sourceLabel || row.source || row.extractor || 'Web',
      ),
      uploader: String(row.uploader || ''),
      duration: Number(row.duration) || 0,
      thumbnail: String(row.thumbnail || ''),
      id: String(row.id || ''),
    });
  }

  return results;
}

/**
 * Search every enabled platform for a query.
 *
 * @param {string} query
 * @param {object} [options]
 * @param {{ search?: Function }} [options.native]
 * @param {number} [options.limit]
 * @param {boolean} [options.includeAdult]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<object[]>}
 */
export async function searchSources(query, options = {}) {
  const text = String(query || '').trim();
  if (!text) throw new Error('A search query is required');
  if (!options.native?.search) {
    throw new Error(
      'Search needs the native bridge (yt-dlp). Install yt-dlp and run ./scripts/install-host.sh.',
    );
  }

  const targets = searchTargets(text, {
    includeAdult: options.includeAdult,
    limit: options.limit,
  });
  if (!targets.length) throw new Error('No search providers are enabled');

  const response = await options.native.search(
    { query: text, targets, limit: Math.max(1, Number(options.limit) || 10) },
    { signal: options.signal, timeoutMs: 180_000 },
  );

  return normalizeSearchResults(response);
}

/**
 * @param {string} query
 * @param {{ includeAdult?: boolean, limit?: number }} [options]
 */
export function searchTargetsFor(query, options = {}) {
  return searchTargets(query, options);
}

export default { searchSources, normalizeSearchResults, searchTargetsFor };
