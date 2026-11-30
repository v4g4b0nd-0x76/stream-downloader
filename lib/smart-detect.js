/**
 * Smart video / stream detection heuristics (URL, Content-Type, size, path).
 */

/** Extensions that are almost always playable progressive media. */
const PROGRESSIVE_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv|ogg)(?:$|[?#])/i;
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|oga|opus)(?:$|[?#])/i;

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
const AUDIO_TYPE = /^audio\//i;
const OCTET = /application\/octet-stream/i;

/** Noise to ignore (ads, beacons, tiny assets). */
const NOISE_PATH =
  /(analytics|tracking|beacon|pixel|adservice|doubleclick|googlesyndication|facebook\.com\/tr|hotjar|sentry)/i;

/** JSON/API paths that are not media playlists. */
const API_PATH = /\/(api|v[0-9]+)\//i;
const SPOTIFY_HOST = /(^|\.)spotify\.com$/i;

/**
 * Spotify hosts serve metadata/protobuf, not downloadable media playlists.
 * @param {string} url
 */
export function isSpotifyMediaHost(url) {
  try {
    return SPOTIFY_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Remove playback range and chunking params from YouTube videoplayback URLs
 * so the URL fetches the full media stream from 0 to end.
 * @param {string} rawUrl
 * @returns {string}
 */
export function cleanMediaUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes('googlevideo.com') && u.pathname.includes('/videoplayback')) {
      u.searchParams.delete('range');
      u.searchParams.delete('rn');
      u.searchParams.delete('rbuf');
      u.searchParams.delete('alr');
      return u.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

/**
 * Extract YouTube video ID from a page URL, video URL, or playback URL.
 * @param {string} url
 * @returns {string}
 */
export function extractYoutubeVideoId(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtube.com') || u.hostname.includes('youtu.be')) {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] || '';
      if (u.hostname.includes('youtu.be')) return u.pathname.replace(/^\//, '') || '';
    }
    if (u.searchParams.get('docid')) return u.searchParams.get('docid');
  } catch {
    // ignore
  }
  return '';
}

/**
 * Clean a YouTube URL to remove playlist/mix parameters when single video download is requested.
 * @param {string} url
 * @param {boolean} [allowPlaylist=false]
 * @returns {string}
 */
export function cleanYoutubeWatchUrl(url, allowPlaylist = false) {
  if (!url || typeof url !== 'string') return url;
  if (allowPlaylist) return url;
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtube.com') || u.hostname.includes('youtu.be')) {
      const v = extractYoutubeVideoId(url);
      if (v) {
        return `https://www.youtube.com/watch?v=${v}`;
      }
    }
  } catch {
    // ignore
  }
  return url;
}

/**
 * Extract a YouTube playlist ID from a playlist or watch URL.
 * @param {string} url
 * @returns {string}
 */
export function extractYoutubePlaylistId(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    if (!u.hostname.includes('youtube.com') && !u.hostname.includes('youtu.be')) return '';
    return u.searchParams.get('list') || '';
  } catch {
    return '';
  }
}

/**
 * Build a canonical playlist URL from any YouTube URL carrying a list param.
 * @param {string} url
 * @returns {string} empty string when no playlist ID is present
 */
export function canonicalYoutubePlaylistUrl(url) {
  const id = extractYoutubePlaylistId(url);
  return id ? `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}` : '';
}

/**
 * Generate quality variants for a YouTube video.
 * @param {boolean} [audioOnly=false]
 */
export function createYoutubeVariants(audioOnly = false) {
  if (audioOnly) {
    return [
      { value: 'best_audio', label: 'Best Audio (320k MP3)', isAudio: true },
      { value: '140', label: '128k AAC Audio', isAudio: true },
      { value: '251', label: '160k Opus Audio', isAudio: true },
    ];
  }
  return [
    { value: '1080p', label: '1080p (MP4)' },
    { value: '720p', label: '720p (MP4)' },
    { value: '480p', label: '480p (MP4)' },
    { value: '360p', label: '360p (MP4)' },
    { value: 'best_audio', label: 'Audio Only (MP3)', isAudio: true },
  ];
}

/**
 * Inspect a YouTube videoplayback URL to extract format, quality and media kind.
 * @param {string} url
 */
export function parseYoutubePlaybackUrl(url) {
  try {
    const u = new URL(url);
    if (!u.hostname.includes('googlevideo.com') || !u.pathname.includes('/videoplayback')) {
      return null;
    }
    const itag = u.searchParams.get('itag') || '';
    const mime = u.searchParams.get('mime') || '';
    const clen = Number(u.searchParams.get('clen')) || undefined;
    const dur = Number(u.searchParams.get('dur')) || undefined;
    const isAudio = mime.startsWith('audio/') || ['140', '249', '250', '251'].includes(itag);
    const videoId = extractYoutubeVideoId(url);

    let qualityLabel = '';
    if (itag === '18') qualityLabel = '360p MP4';
    else if (itag === '22') qualityLabel = '720p MP4';
    else if (itag === '137') qualityLabel = '1080p Video';
    else if (itag === '136') qualityLabel = '720p Video';
    else if (itag === '135') qualityLabel = '480p Video';
    else if (itag === '134') qualityLabel = '360p Video';
    else if (itag === '140') qualityLabel = '128k AAC Audio';
    else if (itag === '251') qualityLabel = '160k Opus Audio';
    else if (itag === '250') qualityLabel = '70k Opus Audio';
    else if (itag === '249') qualityLabel = '50k Opus Audio';
    else if (isAudio) qualityLabel = 'Audio';
    else qualityLabel = 'Video';

    return {
      isAudio,
      itag,
      mime,
      clen,
      dur,
      qualityLabel,
      videoId,
      cleanUrl: cleanMediaUrl(url),
    };
  } catch {
    return null;
  }
}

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

  if (isSpotifyMediaHost(url)) return null;

  let path = url;
  try {
    path = new URL(url).pathname + new URL(url).search;
  } catch {
    // keep raw
  }

  if (NOISE_PATH.test(url)) return null;

  // --- YouTube videoplayback ---
  const yt = parseYoutubePlaybackUrl(url);
  if (yt) {
    const videoId = yt.videoId || extractYoutubeVideoId(url);
    const variants = createYoutubeVariants(yt.isAudio);
    if (yt.isAudio) {
      return {
        kind: 'youtube',
        isAudio: true,
        confidence: 0.99,
        reason: 'youtube-audio',
        downloadable: true,
        label: `YouTube ${yt.qualityLabel || 'Audio'}`,
        cleanUrl: yt.cleanUrl,
        contentLength: yt.clen || contentLength,
        availableFormats: ['mp3', 'm4a'],
        videoId,
        variants,
      };
    }
    return {
      kind: 'youtube',
      confidence: 0.99,
      reason: 'youtube-video',
      downloadable: true,
      label: `YouTube ${yt.qualityLabel || 'Video'}`,
      cleanUrl: yt.cleanUrl,
      contentLength: yt.clen || contentLength,
      availableFormats: ['mp4', 'mp3'],
      videoId,
      variants,
    };
  }

  // --- Strong HLS signals ---
  if (HLS_EXT.test(url) || HLS_TYPE.test(contentType)) {
    return {
      kind: 'hls',
      confidence: 0.98,
      reason: HLS_TYPE.test(contentType) ? 'hls-content-type' : 'hls-extension',
      downloadable: true,
      label: 'HLS',
      availableFormats: ['auto', 'mp4', 'ts', 'mp3'],
    };
  }

  if (smart && (HLS_PATH.test(url) || HLS_QUERY.test(url))) {
    return {
      kind: 'hls',
      confidence: 0.82,
      reason: 'hls-path-heuristic',
      downloadable: true,
      label: 'HLS?',
      availableFormats: ['auto', 'mp4', 'ts', 'mp3'],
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

  // --- Audio ---
  if (AUDIO_EXT.test(url) || AUDIO_TYPE.test(contentType)) {
    const minBytes = 16 * 1024;
    if (typeof contentLength === 'number' && contentLength > 0 && contentLength < minBytes) {
      return null;
    }
    return {
      kind: 'audio',
      confidence: AUDIO_TYPE.test(contentType) ? 0.92 : 0.88,
      reason: AUDIO_TYPE.test(contentType) ? 'audio-content-type' : 'audio-extension',
      downloadable: true,
      label: audioLabel(url, contentType),
      availableFormats: ['mp3', 'm4a'],
    };
  }

  // --- Progressive video ---
  if (PROGRESSIVE_EXT.test(url) || VIDEO_TYPE.test(contentType)) {
    const minBytes = 64 * 1024;
    if (typeof contentLength === 'number' && contentLength > 0 && contentLength < minBytes) {
      return null;
    }
    const isWebm = /\.webm(?:$|[?#])/i.test(url) || /webm/i.test(contentType);
    return {
      kind: 'progressive',
      confidence: VIDEO_TYPE.test(contentType) ? 0.9 : 0.85,
      reason: VIDEO_TYPE.test(contentType) ? 'video-content-type' : 'video-extension',
      downloadable: true,
      label: extLabel(url, contentType),
      availableFormats: isWebm ? ['webm', 'mp3'] : ['mp4', 'mp3'],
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

  // Sniffable playlist without extension: path contains playlist|manifest and no file ext.
  // API paths such as Spotify's /playlist/v2/... are JSON/protobuf, not HLS.
  if (
    smart &&
    !API_PATH.test(path) &&
    /\/(playlist|manifest)(\/|$|\?)/i.test(path) &&
    !/\.\w{2,4}($|\?)/.test(path)
  ) {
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
 * Suggest a short badge label from URL / type for audio.
 * @param {string} url
 * @param {string} [contentType]
 */
function audioLabel(url, contentType = '') {
  const m = url.match(/\.(mp3|m4a|aac|wav|flac|oga|opus)(?:$|[?#])/i);
  if (m) return m[1].toUpperCase();
  const cm = contentType.match(/^audio\/([\w.+-]+)/i);
  if (cm) return cm[1].toUpperCase();
  return 'Audio';
}

/**
 * Score / rank detections so HLS masters beat media playlists beat progressive.
 * @param {{ kind: MediaKind, confidence: number, nowPlaying?: boolean, parsed?: { type?: string } }} item
 */
export function detectionRank(item) {
  let score = (item.confidence || 0) * 100;
  if (item.kind === 'platform') score += 70;
  if (item.kind === 'youtube-playlist') score += 65;
  if (item.kind === 'youtube') score += 60;
  if (item.kind === 'spotify') score += 55;
  if (item.nowPlaying) score += 50;
  if (item.kind === 'hls') score += 50;
  if (item.kind === 'audio') score += 35;
  if (item.kind === 'generic') score += 45;
  if (item.kind === 'progressive') score += 20;
  if (item.kind === 'dash') score += 10;
  if (item.parsed?.type === 'master') score += 30;
  if (item.kind === 'segment') score -= 40;
  return score;
}

export default {
  classifyMediaRequest,
  isSpotifyMediaHost,
  looksLikeHlsBody,
  detectionRank,
  cleanMediaUrl,
  parseYoutubePlaybackUrl,
  extractYoutubeVideoId,
  extractYoutubePlaylistId,
  canonicalYoutubePlaylistUrl,
  createYoutubeVariants,
};
