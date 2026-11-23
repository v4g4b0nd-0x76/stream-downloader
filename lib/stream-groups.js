/**
 * Consolidate HLS detections that belong to the same page/player.
 *
 * A single HLS video can surface many `.m3u8` URLs (master + media playlists,
 * audio renditions, repeated requests with different tokens). The popup should
 * show one decision per source, not one card per URL.
 */

/**
 * @param {string} [url]
 */
function normalizePageUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * @param {any} a
 * @param {any} b
 */
export function isSameHlsGroup(a, b) {
  if (!a || !b) return false;
  if (a.kind !== 'hls' || b.kind !== 'hls') return false;
  if (a.tabId != null && b.tabId != null && a.tabId !== b.tabId) return false;
  const aPage = normalizePageUrl(a.pageUrl);
  const bPage = normalizePageUrl(b.pageUrl);
  if (aPage && bPage) return aPage === bPage;
  // One side has no page URL yet. They are in the same tab, so treat them as
  // the same source rather than showing an extra card.
  return true;
}

/**
 * @param {any} stream
 */
function isMaster(stream) {
  return (
    stream?.parsed?.type === 'master' ||
    (Array.isArray(stream?.parsed?.variants) && stream.parsed.variants.length > 0) ||
    (Array.isArray(stream?.variants) && stream.variants.length > 1)
  );
}

/**
 * @param {any[]} a
 * @param {any[]} b
 */
function mergeVariants(a, b) {
  const out = [];
  const seen = new Set();
  for (const variant of [...(a || []), ...(b || [])]) {
    const url = variant?.url;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(variant);
  }
  out.sort((x, y) => (Number(y?.bandwidth) || 0) - (Number(x?.bandwidth) || 0));
  return out;
}

/**
 * Merge one HLS detection into the existing list.
 * Returns a new list and whether anything meaningful changed.
 *
 * @param {any[]} list
 * @param {any} incoming
 * @returns {{ list: any[], changed: boolean }}
 */
export function mergeHlsStreamList(list, incoming) {
  const current = Array.isArray(list) ? [...list] : [];
  const matches = [];
  for (let i = 0; i < current.length; i += 1) {
    if (isSameHlsGroup(current[i], incoming)) matches.push(i);
  }

  if (matches.length === 0) {
    const fresh = { ...incoming };
    if ((!fresh.variants || fresh.variants.length === 0) && fresh.parsed?.variants?.length) {
      fresh.variants = fresh.parsed.variants;
    }
    current.push(fresh);
    return { list: current, changed: true };
  }

  const primaryIdx = matches[0];
  const existing = current[primaryIdx];
  const incomingMaster = isMaster(incoming);
  const existingMaster = isMaster(existing);

  let chosen = existing;
  if (incomingMaster && !existingMaster) {
    chosen = incoming;
  } else if (incomingMaster && existingMaster) {
    const incomingCount = incoming.parsed?.variants?.length || incoming.variants?.length || 0;
    const existingCount = existing.parsed?.variants?.length || existing.variants?.length || 0;
    if (incomingCount > existingCount) chosen = incoming;
  } else if (!incomingMaster && existingMaster) {
    chosen = existing;
  } else {
    const incomingSegs = incoming.parsed?.segments?.length || 0;
    const existingSegs = existing.parsed?.segments?.length || 0;
    if (incomingSegs > existingSegs) chosen = incoming;
  }

  const variants = mergeVariants(
    existing.parsed?.variants || existing.variants,
    incoming.parsed?.variants || incoming.variants,
  );

  const next = {
    ...existing,
    ...chosen,
    tabId: existing.tabId ?? chosen.tabId,
    pageUrl: existing.pageUrl || chosen.pageUrl,
    title: existing.title || chosen.title,
    detectedAt: existing.detectedAt,
  };

  if (variants.length) {
    next.variants = variants;
    next.parsed = { ...(chosen.parsed || existing.parsed || {}), variants };
  }

  const primaryChanged =
    next.url !== existing.url ||
    next.kind !== existing.kind ||
    next.label !== existing.label ||
    next.title !== existing.title ||
    (next.variants?.length || 0) !== (existing.variants?.length || 0) ||
    next.parsed?.type !== existing.parsed?.type ||
    (next.parsed?.segments?.length || 0) !== (existing.parsed?.segments?.length || 0) ||
    (next.parsed?.variants?.length || 0) !== (existing.parsed?.variants?.length || 0);

  const duplicates = matches.length - 1;
  if (!primaryChanged && duplicates === 0) {
    return { list: current, changed: false };
  }

  const nextList = current.filter((_, i) => i === primaryIdx || !matches.includes(i));
  nextList[primaryIdx] = next;
  return { list: nextList, changed: true };
}

/**
 * Collapse any existing duplicate HLS cards, including state saved before a
 * consolidation change. Non-HLS streams pass through untouched.
 *
 * @param {any[]} list
 * @returns {any[]}
 */
export function consolidateHlsStreams(list) {
  let out = [];
  for (const stream of Array.isArray(list) ? list : []) {
    if (stream?.kind === 'hls') {
      out = mergeHlsStreamList(out, stream).list;
    } else {
      out.push(stream);
    }
  }
  return out;
}

export default {
  isSameHlsGroup,
  mergeHlsStreamList,
  consolidateHlsStreams,
};
