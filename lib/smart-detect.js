/**
 * Smart video / stream detection heuristics (URL, Content-Type, size, path).
 */

/** Extensions that are almost always playable progressive media. */
const PROGRESSIVE_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv|ogg)(?:$|[?#])/i;

/** HLS playlist hints (extension or path). */
const HLS_EXT = /\.m3u8(?:$|[?#])/i;
const HLS_PATH =
  /\/(hls|m3u8|playlist|index|master|rendition|chunklist|manifest)[^/]*\.(m3u8|m3u)(?:$|[?#])/i;
const HLS_QUERY = /[?&](playlist|manifest|m3u8|format=m3u8|type=m3u8)\b/i;
const HLS_SEGMENT_PATH = /\/(seg|segment|chunk|media)[-_]?\d+\.(ts|m4s|mp4)(?:$|[?#])/i;

/** DASH */
const DASH_EXT = /\.mpd(?:$|[?#])/i;
const DASH_TYPE = /application\/dash\+xml/i;

/** Content-types */
const HLS_TYPE = /application\/(vnd\.apple\.mpegurl|x-mpegurl|mpegurl)/i;
const VIDEO_TYPE = /^video\//i;
const OCTET = /application\/octet-stream/i;

/** Noise to ignore (ads, beacons, tiny assets). */
const NOISE_PATH =
  /(analytics|tracking|beacon|pixel|adservice|doubleclick|googlesyndication|facebook\.com\/tr|hotjar|sentry)/i;

/**
 * @typedef {'hls'|'dash'|'progressive'|'segment'|'unknown'} MediaKind
 * @typedef {{
 *   kind: MediaKind,
 *   confidence: number,
 *   reason: string,
 *   downloadable: boolean,
 *   label: string,
 * }} Detection
 */

/**
 * @param {string} url
 * @param {{ contentType?: string, contentLength?: number, smart?: boolean }} [opts]
 * @returns {Detection|null} null = ignore
 */
export function classifyMediaRequest(url, opts = {}) {
  const { contentType = '', contentLength, smart = true } = opts;
  if (!url || !/^https?:/i.test(url)) return null;

  let path = url;
  try {
    path = new URL(url).pathname + new URL(url).search;
  } catch {
    // keep raw
  }

  if (NOISE_PATH.test(url)) return null;

  // --- Strong HLS signals ---
  if (HLS_EXT.test(url) || HLS_TYPE.test(contentType)) {
    return {
      kind: 'hls',
      confidence: 0.98,
      reason: HLS_TYPE.test(contentType) ? 'hls-content-type' : 'hls-extension',
      downloadable: true,
      label: 'HLS',
    };
  }

  if (smart && (HLS_PATH.test(url) || HLS_QUERY.test(url))) {
    return {
      kind: 'hls',
      confidence: 0.82,
      reason: 'hls-path-heuristic',
      downloadable: true,
      label: 'HLS?',
    };
  }

  // --- DASH ---
  if (DASH_EXT.test(url) || DASH_TYPE.test(contentType)) {
    return {
      kind: 'dash',
      confidence: 0.95,
      reason: DASH_TYPE.test(contentType) ? 'dash-content-type' : 'dash-extension',
      downloadable: false,
      label: 'DASH',
    };
  }

  // --- Progressive video ---
  if (PROGRESSIVE_EXT.test(url) || VIDEO_TYPE.test(contentType)) {
    const minBytes = 64 * 1024;
    if (typeof contentLength === 'number' && contentLength > 0 && contentLength < minBytes) {
      return null;
    }
    return {
      kind: 'progressive',
      confidence: VIDEO_TYPE.test(contentType) ? 0.9 : 0.85,
      reason: VIDEO_TYPE.test(contentType) ? 'video-content-type' : 'video-extension',
      downloadable: true,
      label: extLabel(url, contentType),
    };
  }

  // octet-stream with large size + video-ish path
  if (
    smart &&
    OCTET.test(contentType) &&
    typeof contentLength === 'number' &&
    contentLength >= 512 * 1024 &&
    /\.(mp4|m4s|ts|webm)(?:$|[?#])/i.test(url)
  ) {
    return {
      kind: 'progressive',
      confidence: 0.7,
      reason: 'octet-stream-large',
      downloadable: true,
      label: 'Video',
    };
  }

  // HLS media segments alone — useful context but not a full download target
  if (smart && HLS_SEGMENT_PATH.test(url)) {
    return {
      kind: 'segment',
      confidence: 0.55,
      reason: 'hls-segment',
      downloadable: false,
      label: 'Segment',
    };
  }

  // Sniffable playlist without extension: path contains playlist|manifest and no file ext
  if (smart && /\/(playlist|manifest)(\/|$|\?)/i.test(path) && !/\.\w{2,4}($|\?)/.test(path)) {
    return {
      kind: 'hls',
      confidence: 0.6,
      reason: 'playlist-path',
      downloadable: true,
      label: 'Playlist?',
    };
  }

  return null;
}

/**
 * Confirm playlist body is HLS.
 * @param {string} text
 */
export function looksLikeHlsBody(text) {
  if (!text || typeof text !== 'string') return false;
  const head = text.slice(0, 2048);
  return head.includes('#EXTM3U');
}

/**
 * Suggest a short badge label from URL / type.
 * @param {string} url
 * @param {string} [contentType]
 */
function extLabel(url, contentType = '') {
  const m = url.match(/\.(mp4|m4v|webm|mov|mkv|ogv|ogg)(?:$|[?#])/i);
  if (m) return m[1].toUpperCase();
  const cm = contentType.match(/^video\/([\w.+-]+)/i);
  if (cm) return cm[1].toUpperCase();
  return 'Video';
}

/**
 * Score / rank detections so HLS masters beat media playlists beat progressive.
 * @param {{ kind: MediaKind, confidence: number, parsed?: { type?: string } }} item
 */
export function detectionRank(item) {
  let score = (item.confidence || 0) * 100;
  if (item.kind === 'hls') score += 50;
  if (item.kind === 'progressive') score += 20;
  if (item.kind === 'dash') score += 10;
  if (item.parsed?.type === 'master') score += 30;
  if (item.kind === 'segment') score -= 40;
  return score;
}

export default {
  classifyMediaRequest,
  looksLikeHlsBody,
  detectionRank,
};
