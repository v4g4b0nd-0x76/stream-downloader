/**
 * Watch-page → media URL extraction.
 *
 * Streaming sites often ship no master playlist at all: the watch page embeds
 * short-lived signed progressive URLs, e.g.
 *   https://cdn.example/212/63/34/6334885/clip-mp4-480p.mp4?rs=118k&secure=…,1795769240
 * The trailing epoch is an expiry, so a hand-copied link 403s minutes later.
 * These helpers pull the freshest URLs out of the HTML instead, so a download
 * can be re-resolved from the page at any time.
 */

const MEDIA_EXT = /\.(mp4|m4v|webm|mov|m3u8|m3u)(?=$|[?#])/i;

/** Absolute or protocol-relative media URLs, including their query string. */
const ABSOLUTE_MEDIA =
  /(?:https?:)?\/\/[^"'\\\s<>]+?\.(?:mp4|m4v|webm|mov|m3u8|m3u)(?=$|[?#"'\\\s<>])(?:\?[^"'\\\s<>]*)?/gi;

/** Relative media URLs carried in attributes. */
const ATTR_URL =
  /(?:src|content|data-src|data-video|data-file)\s*=\s*["']([^"']+)["']/gi;

/**
 * @param {string} text
 * @returns {string}
 */
function unescapeHtml(text) {
  return String(text || '')
    .replace(/\\u002[fF]/g, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/g, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#x2[fF];/g, '/')
    .replace(/&#47;/g, '/');
}

/**
 * @param {string} url
 * @returns {string}
 */
function pathnameOf(url) {
  try {
    return new URL(url, 'https://placeholder.invalid/').pathname;
  } catch {
    return url;
  }
}

/**
 * Best-effort resolution height from a media filename (`clip-480p.mp4`,
 * `1280x720.mp4`). 0 when the name carries no quality hint.
 *
 * @param {string} url
 * @returns {number}
 */
export function qualityFromUrl(url) {
  const pathname = pathnameOf(url);
  const heightTag = pathname.match(/[-_.](\d{3,4})p(?:[-_.]|$)/i);
  if (heightTag) return Number(heightTag[1]);
  const wxh = pathname.match(/(\d{3,4})x(\d{3,4})/);
  if (wxh) return Math.min(Number(wxh[1]), Number(wxh[2]));
  return 0;
}

/**
 * Numeric content id from the page URL (`…/video6334885` or `…/6334885/…`).
 *
 * @param {string} pageUrl
 * @returns {string}
 */
export function pageMediaId(pageUrl) {
  try {
    const { pathname } = new URL(pageUrl);
    const match =
      pathname.match(/video[-_]?(\d{4,})/i) ||
      pathname.match(/\/(\d{5,})(?:\/|$)/);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

/**
 * @param {string} html
 * @returns {string}
 */
function extractTitle(html) {
  const source = String(html || '');
  const meta =
    source.match(
      /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i,
    ) ||
    source.match(
      /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i,
    );
  const tag = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const raw = (meta && meta[1]) || (tag && tag[1]) || '';
  return unescapeHtml(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+[-|–]\s+[A-Za-z0-9.-]+\.[a-z]{2,6}$/i, '')
    .replace(/\.(mp4|m4v|webm|mov|m3u8)$/i, '')
    .trim();
}

/**
 * Extract deduped media URLs from a watch page.
 *
 * When the page URL carries a content id, media paths containing that id win
 * over unrelated assets (trailers, related clips, ad creatives).
 *
 * @param {string} html
 * @param {string} [pageUrl]
 * @returns {{ pageUrl: string, title: string, items: Array<{url:string,kind:'progressive'|'hls',ext:string,height:number,label:string}> }}
 */
export function extractPageMedia(html, pageUrl = '') {
  const text = unescapeHtml(html);
  const base = pageUrl || undefined;
  /** @type {Array<{url:string,kind:'progressive'|'hls',ext:string,height:number,label:string}>} */
  const items = [];
  const seenPaths = new Set();

  const push = (value) => {
    const raw = String(value || '').trim();
    if (!raw || /^(data|blob|javascript|about):/i.test(raw)) return;
    const candidate = raw.startsWith('//') ? `https:${raw}` : raw;
    if (!MEDIA_EXT.test(candidate)) return;

    let resolved;
    try {
      resolved = new URL(candidate, base).toString();
    } catch {
      return;
    }

    const extMatch = pathnameOf(resolved).match(MEDIA_EXT);
    if (!extMatch) return;
    const ext = extMatch[1].toLowerCase();
    const pathname = pathnameOf(resolved);

    if (seenPaths.has(pathname)) return;
    seenPaths.add(pathname);

    const height = qualityFromUrl(resolved);
    items.push({
      url: resolved,
      kind: ext === 'm3u8' || ext === 'm3u' ? 'hls' : 'progressive',
      ext,
      height,
      label: height ? `${height}p` : 'Original',
    });
  };

  for (const match of text.matchAll(ABSOLUTE_MEDIA)) push(match[0]);
  for (const match of text.matchAll(ATTR_URL)) {
    const value = match[1].trim();
    if (!MEDIA_EXT.test(value) || /\s/.test(value)) continue;
    try {
      push(new URL(value, base || 'https://placeholder.invalid/').toString());
    } catch {
      // ignore unusable attributes
    }
  }

  const id = pageMediaId(pageUrl);
  let selected = items;
  if (id) {
    const matching = items.filter((item) => pathnameOf(item.url).includes(id));
    if (matching.length) selected = matching;
  }

  const visible = selected
    .filter((item) => item.kind === 'progressive')
    .sort((a, b) => b.height - a.height)
    .concat(selected.filter((item) => item.kind === 'hls'));

  return {
    pageUrl: pageUrl || '',
    title: extractTitle(html),
    items: visible,
  };
}

export default {
  extractPageMedia,
  qualityFromUrl,
  pageMediaId,
};
