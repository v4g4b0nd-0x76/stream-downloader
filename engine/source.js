/**
 * Link-first source inspection for the shared engine.
 *
 * Takes a user-supplied URL (HLS, progressive media, YouTube, Spotify) and
 * returns a JSON-serializable source descriptor with quality/format choices.
 * No browser or Node globals are required: callers pass fetchImpl/headers.
 */

import {
  classifyMediaRequest,
  extractYoutubeVideoId,
  extractYoutubePlaylistId,
} from '../lib/smart-detect.js';
import { parseSpotifyUrl, spotifyLabel, createSpotifyFormats } from '../lib/spotify.js';
import {
  matchPlatform,
  formatsFromMetadata,
  qualitiesFromMetadata,
  defaultFormatFor,
} from '../lib/platforms.js';
import { extractPageMedia } from '../lib/page-media.js';
import { inspectPlaylist } from './hls.js';
import {
  probeProgressive,
  inferMediaExtension,
  isHlsContentType,
  isMediaContentType,
} from './progressive.js';

const YOUTUBE_HOST = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

/**
 * @param {string} url
 */
export function isYouTubeUrl(url) {
  try {
    return YOUTUBE_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * @param {string} url
 */
function titleFromUrl(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    const last = parts.pop() || 'media';
    const isHls = /\.(m3u8|m3u)$/i.test(last);
    let base = last.replace(
      /\.(m3u8|m3u|mp4|webm|mov|m4s|ts|mp3|m4a|aac|opus|flac|wav)$/i,
      '',
    );

    if (/^(master|index|playlist|manifest|media|stream)$/i.test(base)) {
      const parent = parts.pop() || '';
      base = parent || (isHls ? 'HLS stream' : 'media');
    }

    return base.replace(/[_-]+/g, ' ').trim() || 'media';
  } catch {
    return 'media';
  }
}

/**
 * @param {'fmp4'|'ts'|'unknown'|string} segmentFormat
 * @returns {string[]}
 */
function formatsForHls(segmentFormat) {
  if (segmentFormat === 'fmp4') return ['mp4', 'm4a'];
  if (segmentFormat === 'ts') return ['ts', 'm4a'];
  return ['mp4', 'ts', 'm4a', 'auto'];
}

/**
 * @param {string} url
 */
function looksLikeM3u8(url) {
  try {
    return /\.(m3u8|m3u)(?:$|[?#])/i.test(new URL(url).pathname);
  } catch {
    return /\.(m3u8|m3u)(?:$|[?#])/i.test(url);
  }
}

/**
 * @param {object} options
 * @param {string} options.url
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 * @param {Record<string,string>} [options.headers]
 */
async function inspectHlsSource({ url, fetchImpl, signal }) {
  const info = await inspectPlaylist(url, fetchImpl, signal);
  const isMaster = info.type === 'master' && info.variants.length > 0;
  const qualities = isMaster
    ? info.variants.map((v, index) => ({
        id: v.url,
        label:
          String(v.label || '')
            .split(' · ')[0]
            .trim() || `Variant ${index + 1}`,
        bandwidth: v.bandwidth || v.averageBandwidth || 0,
        averageBandwidth: v.averageBandwidth || 0,
        resolution: v.resolution || '',
        sizeBytes: null,
      }))
    : [
        {
          id: 'auto',
          label: 'Source',
          bandwidth: 0,
          resolution: '',
          sizeBytes: null,
          duration: info.durationApprox,
          segments: info.segmentCount,
        },
      ];

  return {
    kind: 'hls',
    url: info.url || url,
    title: titleFromUrl(url),
    type: info.type,
    isMaster,
    qualities,
    formats: formatsForHls(info.segmentFormat),
    duration: info.durationApprox,
    segmentCount: info.segmentCount,
    segmentFormat: info.segmentFormat,
    encrypted: !!info.encrypted,
    encryptionMethod: info.encryptionMethod || '',
    isLive: !!info.isLive,
    warnings: info.warnings || [],
    sizeBytes: null,
    requiresNative: null,
  };
}

/**
 * @param {object} options
 * @param {string} options.url
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 * @param {Record<string,string>} [options.headers]
 */
async function inspectProgressiveSource({ url, fetchImpl, signal, headers }) {
  const probe = await probeProgressive(url, { fetchImpl, signal, headers });
  const ext = inferMediaExtension(probe.contentType, url);
  return {
    kind: 'progressive',
    url,
    title: titleFromUrl(url),
    type: 'progressive',
    qualities: [
      {
        id: 'auto',
        label: 'Original',
        extension: ext,
        contentType: probe.contentType,
        sizeBytes: probe.sizeBytes || null,
      },
    ],
    formats: [ext],
    sizeBytes: probe.sizeBytes || null,
    contentType: probe.contentType,
    supportsRanges: !!probe.supportsRanges,
    warnings: [],
    requiresNative: null,
  };
}

/**
 * @param {string} url
 * @param {object} options
 */
async function looksLikeHls(url, options) {
  const { fetchImpl = fetch, signal, headers = {} } = options;
  try {
    const res = await fetchImpl(url, {
      headers: { ...headers, Range: 'bytes=0-2047' },
      signal,
    });
    if (!res.ok) return false;
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (/^(video|audio)\//i.test(type)) {
      await res.body?.cancel?.();
      return false;
    }
    const text = await res.text();
    return /^\s*#EXTM3U/.test(text);
  } catch {
    return false;
  }
}

/**
 * Resolve a watch page that embeds signed progressive/HLS URLs.
 *
 * Signed CDN links expire (the `secure=…,<epoch>` token), so a download should
 * always resolve them from the page at inspect time rather than reuse a URL
 * copied out of the network tab.
 *
 * @param {object} options
 * @param {string} options.url
 * @param {typeof fetch} options.fetchImpl
 * @param {AbortSignal} [options.signal]
 * @param {Record<string,string>} [options.headers]
 */
async function inspectPageSource({ url, fetchImpl, signal, headers }) {
  const res = await fetchImpl(url, {
    headers: {
      ...headers,
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    },
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching page ${url}`);

  const page = extractPageMedia(await res.text(), url);
  const progressive = page.items.filter((item) => item.kind === 'progressive');
  const title = page.title || titleFromUrl(url);

  if (progressive.length) {
    const primary = progressive[0];
    return {
      kind: 'progressive',
      url: primary.url,
      pageUrl: url,
      referer: url,
      title,
      type: 'progressive',
      qualities: progressive.map((item) => ({
        id: item.url,
        label: item.label,
        height: item.height,
        extension: item.ext,
        contentType: item.ext === 'webm' ? 'video/webm' : 'video/mp4',
        sizeBytes: null,
      })),
      formats: [...new Set(progressive.map((item) => item.ext))],
      contentType: primary.ext === 'webm' ? 'video/webm' : 'video/mp4',
      sizeBytes: null,
      warnings: [],
      requiresNative: null,
    };
  }

  const playlist = page.items.find((item) => item.kind === 'hls');
  if (playlist) {
    const source = await inspectHlsSource({
      url: playlist.url,
      fetchImpl,
      signal,
    });
    return { ...source, pageUrl: url, referer: url, title };
  }

  throw new Error(
    'That page does not look like a direct media stream — no downloadable media URL was found. ' +
      'Use a page with an HTML5 player or a direct .m3u8/media link.',
  );
}

/**
 * @param {string} url
 * @param {object} options
 * @param {string} [options.spotifyTitle]
 */
async function inspectSpotifySource(url, options) {
  const parsed = parseSpotifyUrl(url);
  if (!parsed) throw new Error(`Not a Spotify track/album/playlist/artist URL: ${url}`);

  let title = `Spotify ${spotifyLabel(parsed.type)}`;
  let coverUrl = '';
  try {
    const { fetchImpl = fetch, signal } = options;
    const endpoint = `https://open.spotify.com/oembed?url=${encodeURIComponent(parsed.url)}`;
    const res = await fetchImpl(endpoint, { signal });
    if (res.ok) {
      const data = await res.json();
      if (data?.title) title = data.title;
      if (data?.thumbnail_url) coverUrl = data.thumbnail_url;
    }
  } catch {
    // Private/unavailable playlists are resolved by spotDL with user auth.
  }

  return {
    kind: 'spotify',
    url: parsed.url,
    title,
    coverUrl,
    spotifyType: parsed.type,
    spotifyId: parsed.id,
    formats: createSpotifyFormats(),
    bitrates: [
      { id: '128k', label: '128 kbps (standard)' },
      { id: 'auto', label: 'Match source' },
      { id: '256k', label: '256 kbps (Premium cookies)', requiresCookies: true },
    ],
    warnings: [],
    sizeBytes: null,
    requiresNative: 'spotdl',
  };
}

/**
 * @param {string} url
 * @param {object} options
 */
async function inspectYouTubeSource(url, options) {
  const parsed = new URL(url);
  const playlistId = extractYoutubePlaylistId(url);
  const videoId = extractYoutubeVideoId(url);
  const isPlaylist = parsed.pathname === '/playlist' && !!playlistId;
  const isChannel = /^\/(?:@|channel\/|user\/|c\/)/i.test(parsed.pathname);

  if (!isPlaylist && !videoId) {
    if (isChannel) {
      throw new Error(
        'YouTube channel pages are not a single downloadable item. Use a video or playlist URL.',
      );
    }
    throw new Error(`Unsupported YouTube URL: ${url}`);
  }

  const qualities = [
    { id: 'best', label: 'Best available', detail: 'video + audio', sizeBytes: null },
    { id: '2160p', label: '2160p (4K)', sizeBytes: null },
    { id: '1440p', label: '1440p', sizeBytes: null },
    { id: '1080p', label: '1080p', sizeBytes: null },
    { id: '720p', label: '720p', sizeBytes: null },
    { id: '480p', label: '480p', sizeBytes: null },
    { id: '360p', label: '360p', sizeBytes: null },
  ];

  const canonical = isPlaylist
    ? `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${
        playlistId ? `&list=${encodeURIComponent(playlistId)}` : ''
      }`;

  return {
    kind: isPlaylist ? 'youtube-playlist' : 'youtube',
    url: canonical,
    title: isPlaylist ? 'YouTube playlist' : 'YouTube video',
    type: isPlaylist ? 'playlist' : 'video',
    qualities,
    formats: ['mp4', 'mp3'],
    playlist: isPlaylist,
    hasPlaylist: !!playlistId,
    videoId: videoId || '',
    playlistId: playlistId || '',
    warnings: [],
    sizeBytes: null,
    requiresNative: 'ytdlp',
  };
}

/**
 * Apply yt-dlp metadata (title, duration, real formats) to a source.
 *
 * @param {object} source
 * @param {object} meta
 * @param {object|null} platform
 */
function applyNativeMetadata(source, meta, platform) {
  if (meta.title) source.title = String(meta.title);
  if (Number(meta.duration) > 0) source.duration = Number(meta.duration);
  if (meta.thumbnail) source.coverUrl = String(meta.thumbnail);
  if (meta.uploader) source.uploader = String(meta.uploader);
  if (meta.extractor) source.extractor = String(meta.extractor);
  if (meta.webpageUrl) source.webpageUrl = String(meta.webpageUrl);
  if (meta.isLive) source.isLive = true;

  const rawFormats = Array.isArray(meta.formats) ? meta.formats : [];
  const formats = formatsFromMetadata(rawFormats, platform);
  source.formats = formats;
  source.formatCount = rawFormats.length;

  if (rawFormats.length) {
    const defaultFormat = defaultFormatFor(platform, formats);
    const { byFormat } = qualitiesFromMetadata(rawFormats, {
      formats,
      platform,
    });
    source.defaultFormat = defaultFormat;
    source.qualitiesByFormat = byFormat;
    if (Array.isArray(byFormat[defaultFormat]) && byFormat[defaultFormat].length) {
      source.qualities = byFormat[defaultFormat];
    }
  }
}

/**
 * Resolve a platform link (or any URL yt-dlp understands) through the native
 * host. The descriptor is returned even when metadata is unavailable, so the
 * download can still be attempted and report a precise host error.
 *
 * @param {object} options
 * @param {string} options.url
 * @param {object|null} [options.platform]
 * @param {object} options.options
 * @returns {Promise<object|null>}
 */
async function inspectNativeSource({ url, platform = null, options = {} }) {
  if (platform?.native === 'spotdl') {
    throw new Error(`Unsupported ${platform.label} URL: ${url}`);
  }
  if (platform && platform.downloadable === false) {
    throw new Error(
      `${platform.label} streams are DRM-protected and cannot be downloaded. ` +
        'Use a DRM-free source or a direct media link instead.',
    );
  }

  const native = options.native;
  // Unknown pages only become a generic native job when the bridge can inspect
  // them; otherwise keep the explicit "not media" error for direct callers.
  if (!platform && !native?.metadata) return null;

  const formats = platform?.formats?.length
    ? [...platform.formats]
    : ['mp4', 'mp3'];
  const defaultFormat = defaultFormatFor(platform, formats);
  const source = {
    kind: platform ? 'platform' : 'generic',
    platform: platform?.id || 'web',
    platformLabel: platform?.label || 'Web',
    category: platform?.category || 'web',
    url,
    title: platform ? `${platform.label} link` : titleFromUrl(url),
    type: 'platform',
    qualities: [{ id: 'best', label: 'Best available', sizeBytes: null }],
    formats,
    defaultFormat,
    warnings: [],
    sizeBytes: null,
    requiresNative: 'ytdlp',
    downloadable: true,
  };

  if (native?.metadata) {
    try {
      const meta = await native.metadata(
        {
          jobId: `inspect-${Date.now()}`,
          url,
          proxy: options.proxy || '',
          cookiesFromBrowser: options.cookiesFromBrowser || '',
          playerClient: options.playerClient || '',
        },
        { signal: options.signal },
      );
      applyNativeMetadata(source, meta || {}, platform);
    } catch (err) {
      source.warnings.push(
        `Could not read ${source.platformLabel} metadata: ${err?.message || err}`,
      );
    }
  }

  return source;
}

/**
 * Inspect a link and return a source descriptor with choices.
 *
 * @param {string} input
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 * @param {Record<string,string>} [options.headers]
 * @param {object} [options.native] Native bridge ({ metadata }) for platform links
 * @param {string} [options.proxy]
 * @param {string} [options.cookiesFromBrowser]
 * @param {string} [options.playerClient]
 * @returns {Promise<object>}
 */
export async function inspectSource(input, options = {}) {
  const url = String(input || '').trim();
  if (!url) throw new Error('A media URL is required');
  if (!/^https?:\/\//i.test(url) && !/^spotify:/i.test(url)) {
    throw new Error('Only http(s) and spotify: URLs are supported');
  }

  const fetchImpl = options.fetchImpl || fetch;
  const signal = options.signal;
  const headers = options.headers || {};

  const spotify = parseSpotifyUrl(url);
  if (spotify) {
    return inspectSpotifySource(url, { ...options, fetchImpl });
  }

  if (isYouTubeUrl(url)) {
    return inspectYouTubeSource(url, options);
  }

  const detection = classifyMediaRequest(url);
  const strongHls = looksLikeM3u8(url) || detection?.kind === 'hls';

  if (strongHls) {
    try {
      return await inspectHlsSource({ url, fetchImpl, signal });
    } catch (err) {
      if (looksLikeM3u8(url)) throw err;
      // Heuristic HLS with no extension: fall through to progressive probing.
    }
  }

  if (detection?.kind === 'dash') {
    throw new Error(
      'DASH (.mpd) is detect-only. Use yt-dlp/ffmpeg for a downloadable rendition.',
    );
  }

  if (detection?.kind === 'progressive' || detection?.kind === 'audio') {
    return inspectProgressiveSource({ url, fetchImpl, signal, headers });
  }

  // Known platform pages go through yt-dlp; direct media above keeps the
  // dependency-free path even when it is hosted on a platform domain.
  const platform = matchPlatform(url);
  if (platform) {
    return inspectNativeSource({ url, platform, options });
  }

  // Unknown URL: inspect headers first, then sniff only small/generic bodies.
  let probe;
  try {
    probe = await probeProgressive(url, { fetchImpl, signal, headers });
  } catch (err) {
    if (strongHls) throw err;
    const fallback = await inspectNativeSource({ url, options });
    if (fallback) return fallback;
    throw new Error(
      `Could not read this URL as media. Use a direct .m3u8 or media file link, or a YouTube/Spotify URL. (${err.message})`,
    );
  }

  if (isHlsContentType(probe.contentType)) {
    return inspectHlsSource({ url, fetchImpl, signal });
  }

  if (/^(text\/html|application\/xhtml\+xml)/i.test(probe.contentType)) {
    try {
      return await inspectPageSource({ url, fetchImpl, signal, headers });
    } catch (err) {
      const fallback = await inspectNativeSource({ url, options });
      if (fallback) return fallback;
      throw err;
    }
  }

  if (
    probe.contentType === 'text/plain' &&
    (!probe.sizeBytes || probe.sizeBytes < 2 * 1024 * 1024)
  ) {
    if (await looksLikeHls(url, { fetchImpl, signal, headers })) {
      return inspectHlsSource({ url, fetchImpl, signal });
    }
  }

  if (isMediaContentType(probe.contentType)) {
    const ext = inferMediaExtension(probe.contentType, url);
    return {
      kind: 'progressive',
      url,
      title: titleFromUrl(url),
      type: 'progressive',
      qualities: [
        {
          id: 'auto',
          label: 'Original',
          extension: ext,
          contentType: probe.contentType,
          sizeBytes: probe.sizeBytes || null,
        },
      ],
      formats: [ext],
      sizeBytes: probe.sizeBytes || null,
      contentType: probe.contentType,
      supportsRanges: !!probe.supportsRanges,
      warnings: [],
      requiresNative: null,
    };
  }

  const fallback = await inspectNativeSource({ url, options });
  if (fallback) return fallback;

  throw new Error(
    `That URL does not look like a direct media stream (Content-Type: ${probe.contentType || 'unknown'}). ` +
      'Use a direct .m3u8/media link, or a YouTube/Spotify page URL.',
  );
}

/**
 * Pick a quality by 1-based index, id, or label.
 *
 * @param {object} source
 * @param {string|number} [wanted]
 */
export function pickQuality(source, wanted) {
  return pickQualityFrom(source?.qualities || [], wanted);
}

/**
 * Pick a quality from an explicit list (used when audio/video choices differ).
 *
 * @param {object[]} qualities
 * @param {string|number} [wanted]
 */
export function pickQualityFrom(qualities, wanted) {
  const list = Array.isArray(qualities) ? qualities : [];
  if (!list.length) return null;
  if (wanted == null || wanted === '') return list[0];

  const index = Number(wanted);
  if (Number.isInteger(index) && index >= 1 && index <= list.length) {
    return list[index - 1];
  }

  const needle = String(wanted).trim().toLowerCase();
  return (
    list.find(
      (q) =>
        String(q.id).toLowerCase() === needle ||
        String(q.label).toLowerCase() === needle ||
        String(q.label).toLowerCase().startsWith(`${needle} `),
    ) || null
  );
}

/**
 * @param {object} source
 * @param {string} [wanted]
 */
export function pickFormat(source, wanted) {
  const formats = source?.formats || [];
  if (!formats.length) return '';
  if (!wanted) return formats[0];
  const needle = String(wanted).trim().toLowerCase();
  const found = formats.find((f) => String(f).toLowerCase() === needle);
  if (!found) {
    throw new Error(`Unsupported format "${wanted}". Available: ${formats.join(', ')}`);
  }
  return found;
}

/**
 * @param {object} source
 * @param {string} [wanted]
 * @param {boolean} [hasCookies]
 */
export function pickSpotifyBitrate(source, wanted, hasCookies = false) {
  const bitrates = (source?.bitrates || []).filter(
    (b) => !b.requiresCookies || hasCookies,
  );
  if (!bitrates.length) return null;
  if (!wanted) return bitrates[0];
  const needle = String(wanted).trim().toLowerCase();
  const found = bitrates.find(
    (b) => String(b.id).toLowerCase() === needle,
  );
  if (!found) {
    throw new Error(
      `Unsupported bitrate "${wanted}". Available: ${bitrates.map((b) => b.id).join(', ')}`,
    );
  }
  return found;
}

export default {
  inspectSource,
  pickQuality,
  pickQualityFrom,
  pickFormat,
  pickSpotifyBitrate,
  isYouTubeUrl,
};
