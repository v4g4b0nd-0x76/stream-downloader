/**
 * Platform registry for universal link handling.
 *
 * The native host is URL-agnostic: yt-dlp already knows how to extract most
 * video, music, social, and adult sites. This registry supplies the missing
 * product layer — a stable host matcher, human labels, default formats, and
 * search providers — so every client (extension, CLI/TUI, bot) treats an
 * arbitrary link the same way.
 */

export const PLATFORM_CATEGORIES = Object.freeze({
  video: 'Video',
  music: 'Music',
  social: 'Social',
  live: 'Live',
  adult: 'Adult',
  web: 'Web',
});

export const VIDEO_EXTENSIONS = Object.freeze([
  'mp4',
  'webm',
  'mkv',
  'mov',
  'flv',
  '3gp',
]);
export const AUDIO_EXTENSIONS = Object.freeze([
  'mp3',
  'm4a',
  'opus',
  'flac',
  'ogg',
  'wav',
  'aac',
]);

const VIDEO_EXT = new Set(VIDEO_EXTENSIONS);
const AUDIO_EXT = new Set(AUDIO_EXTENSIONS);

/**
 * @param {object} config
 */
function platform(config) {
  return {
    category: 'video',
    native: 'ytdlp',
    downloadable: true,
    formats: ['mp4', 'mp3'],
    defaultFormat: 'mp4',
    ...config,
    hosts: Object.freeze((config.hosts || []).map((host) => host.toLowerCase())),
  };
}

/**
 * The catalog is ordered from most specific to most generic.
 * `adult` platforms are hidden from search/catalog helpers unless opted in.
 */
export const PLATFORMS = Object.freeze([
  platform({
    id: 'youtube',
    label: 'YouTube',
    category: 'video',
    hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
    search: { kind: 'ytsearch' },
  }),
  platform({
    id: 'vimeo',
    label: 'Vimeo',
    hosts: ['vimeo.com'],
    search: { kind: 'url', url: (q) => `https://vimeo.com/search?q=${encodeURIComponent(q)}` },
  }),
  platform({
    id: 'dailymotion',
    label: 'Dailymotion',
    hosts: ['dailymotion.com', 'dai.ly'],
  }),
  platform({
    id: 'twitch',
    label: 'Twitch',
    category: 'live',
    hosts: ['twitch.tv', 'clips.twitch.tv'],
    formats: ['mp4', 'mp3'],
  }),
  platform({
    id: 'rumble',
    label: 'Rumble',
    hosts: ['rumble.com'],
  }),
  platform({
    id: 'odysee',
    label: 'Odysee',
    hosts: ['odysee.com', 'lbry.tv'],
  }),
  platform({
    id: 'streamable',
    label: 'Streamable',
    hosts: ['streamable.com'],
  }),
  platform({
    id: 'loom',
    label: 'Loom',
    hosts: ['loom.com'],
  }),
  platform({
    id: 'bilibili',
    label: 'Bilibili',
    hosts: ['bilibili.com', 'b23.tv'],
  }),
  platform({
    id: 'bitchute',
    label: 'BitChute',
    hosts: ['bitchute.com'],
  }),
  platform({
    id: 'kick',
    label: 'Kick',
    category: 'live',
    hosts: ['kick.com'],
    formats: ['mp4', 'mp3'],
  }),
  platform({
    id: 'archive',
    label: 'Internet Archive',
    hosts: ['archive.org'],
    formats: ['mp4', 'webm', 'mp3', 'm4a'],
  }),
  platform({
    id: 'nicovideo',
    label: 'Niconico',
    hosts: ['nicovideo.jp', 'nico.ms'],
  }),

  platform({
    id: 'spotify',
    label: 'Spotify',
    category: 'music',
    native: 'spotdl',
    hosts: ['spotify.com', 'open.spotify.com'],
    formats: ['mp3', 'm4a', 'opus', 'flac'],
    defaultFormat: 'mp3',
  }),
  platform({
    id: 'soundcloud',
    label: 'SoundCloud',
    category: 'music',
    hosts: ['soundcloud.com', 'snd.sc'],
    formats: ['mp3', 'm4a', 'opus'],
    defaultFormat: 'mp3',
    search: { kind: 'scsearch' },
  }),
  platform({
    id: 'bandcamp',
    label: 'Bandcamp',
    category: 'music',
    hosts: ['bandcamp.com'],
    formats: ['mp3', 'flac', 'm4a'],
    defaultFormat: 'mp3',
  }),
  platform({
    id: 'mixcloud',
    label: 'Mixcloud',
    category: 'music',
    hosts: ['mixcloud.com'],
    formats: ['mp3', 'm4a'],
    defaultFormat: 'mp3',
  }),
  platform({
    id: 'audiomack',
    label: 'Audiomack',
    category: 'music',
    hosts: ['audiomack.com'],
    formats: ['mp3', 'm4a'],
    defaultFormat: 'mp3',
  }),
  platform({
    id: 'deezer',
    label: 'Deezer',
    category: 'music',
    hosts: ['deezer.com'],
    formats: [],
    downloadable: false,
  }),
  platform({
    id: 'tidal',
    label: 'Tidal',
    category: 'music',
    hosts: ['tidal.com'],
    formats: [],
    downloadable: false,
  }),
  platform({
    id: 'apple-music',
    label: 'Apple Music',
    category: 'music',
    hosts: ['music.apple.com'],
    formats: [],
    downloadable: false,
  }),
  platform({
    id: 'amazon-music',
    label: 'Amazon Music',
    category: 'music',
    hosts: ['music.amazon.com', 'music.amazon.co.uk', 'music.amazon.de'],
    formats: [],
    downloadable: false,
  }),

  platform({
    id: 'tiktok',
    label: 'TikTok',
    category: 'social',
    hosts: ['tiktok.com'],
  }),
  platform({
    id: 'instagram',
    label: 'Instagram',
    category: 'social',
    hosts: ['instagram.com'],
  }),
  platform({
    id: 'facebook',
    label: 'Facebook',
    category: 'social',
    hosts: ['facebook.com', 'fb.watch'],
  }),
  platform({
    id: 'x',
    label: 'X',
    category: 'social',
    hosts: ['x.com', 'twitter.com'],
  }),
  platform({
    id: 'reddit',
    label: 'Reddit',
    category: 'social',
    hosts: ['reddit.com', 'redd.it'],
  }),
  platform({
    id: 'pinterest',
    label: 'Pinterest',
    category: 'social',
    hosts: ['pinterest.com', 'pin.it'],
  }),
  platform({
    id: 'linkedin',
    label: 'LinkedIn',
    category: 'social',
    hosts: ['linkedin.com'],
  }),
  platform({
    id: 'snapchat',
    label: 'Snapchat',
    category: 'social',
    hosts: ['snapchat.com'],
  }),
  platform({
    id: 'threads',
    label: 'Threads',
    category: 'social',
    hosts: ['threads.net'],
  }),
  platform({
    id: 'telegram',
    label: 'Telegram',
    category: 'social',
    hosts: ['t.me', 'telegram.me'],
  }),

  platform({
    id: 'pornhub',
    label: 'Pornhub',
    category: 'adult',
    adult: true,
    hosts: ['pornhub.com'],
    search: { kind: 'url', url: (q) => `https://www.pornhub.com/video/search?search=${encodeURIComponent(q)}` },
  }),
  platform({
    id: 'xvideos',
    label: 'XVideos',
    category: 'adult',
    adult: true,
    hosts: ['xvideos.com'],
    search: { kind: 'url', url: (q) => `https://www.xvideos.com/?k=${encodeURIComponent(q)}` },
  }),
  platform({
    id: 'xnxx',
    label: 'XNXX',
    category: 'adult',
    adult: true,
    hosts: ['xnxx.com'],
  }),
  platform({
    id: 'redtube',
    label: 'RedTube',
    category: 'adult',
    adult: true,
    hosts: ['redtube.com'],
  }),
  platform({
    id: 'youporn',
    label: 'YouPorn',
    category: 'adult',
    adult: true,
    hosts: ['youporn.com'],
  }),
  platform({
    id: 'spankbang',
    label: 'SpankBang',
    category: 'adult',
    adult: true,
    hosts: ['spankbang.com'],
  }),
  platform({
    id: 'xhamster',
    label: 'xHamster',
    category: 'adult',
    adult: true,
    hosts: ['xhamster.com'],
  }),
  platform({
    id: 'eporner',
    label: 'Eporner',
    category: 'adult',
    adult: true,
    hosts: ['eporner.com'],
  }),
  platform({
    id: 'beeg',
    label: 'Beeg',
    category: 'adult',
    adult: true,
    hosts: ['beeg.com'],
  }),
  platform({
    id: 'hqporner',
    label: 'HQPorner',
    category: 'adult',
    adult: true,
    hosts: ['hqporner.com'],
  }),
  platform({
    id: 'hanime',
    label: 'HAnime',
    category: 'adult',
    adult: true,
    hosts: ['hanime.tv'],
  }),
]);

/**
 * @param {string} url
 * @returns {object|null}
 */
export function matchPlatform(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
  return (
    PLATFORMS.find((item) =>
      item.hosts.some(
        (candidate) =>
          host === candidate || host.endsWith(`.${candidate}`),
      ),
    ) || null
  );
}

/**
 * @param {string} [format]
 */
export function isAudioFormat(format) {
  return AUDIO_EXT.has(String(format || '').toLowerCase());
}

/**
 * @param {object|null|undefined} platform
 * @param {string[]} [formats]
 */
export function defaultFormatFor(platform, formats = []) {
  const preferred =
    platform?.defaultFormat ||
    (platform?.category === 'music' ? 'mp3' : 'mp4');
  if (formats.includes(preferred)) return preferred;
  if (formats.includes('mp4')) return 'mp4';
  if (formats.includes('mp3')) return 'mp3';
  return formats[0] || preferred;
}

/**
 * Turn yt-dlp's raw formats into a small menu of real containers.
 *
 * @param {object[]} [rawFormats]
 * @param {object|null} [platform]
 * @returns {string[]}
 */
export function formatsFromMetadata(rawFormats = [], platform = null) {
  const seen = new Set();
  for (const format of rawFormats) {
    const ext = String(format?.ext || '').toLowerCase();
    if (!ext || ext === 'mhtml' || ext === 'none') continue;
    if (VIDEO_EXT.has(ext) || AUDIO_EXT.has(ext)) seen.add(ext);
  }

  const ordered = [];
  const push = (ext) => {
    if (!ordered.includes(ext)) ordered.push(ext);
  };
  const videoOrder = ['mp4', 'webm', 'mkv', 'mov', 'flv', '3gp'];
  const audioOrder = ['mp3', 'm4a', 'opus', 'flac', 'ogg', 'wav', 'aac'];
  const realVideo = videoOrder.filter((ext) => seen.has(ext));
  const realAudio = audioOrder.filter((ext) => seen.has(ext));
  const hasAudio = rawFormats.some(
    (format) => format?.acodec && format.acodec !== 'none',
  );

  if (platform?.category === 'music') {
    for (const ext of realAudio) push(ext);
    // Audio can always be extracted/transcoded by yt-dlp + ffmpeg.
    if (hasAudio) {
      push('mp3');
      push('m4a');
    }
    for (const ext of realVideo) push(ext);
  } else {
    for (const ext of realVideo) push(ext);
    for (const ext of realAudio) push(ext);
    if (hasAudio) {
      push('mp3');
      push('m4a');
    }
  }

  if (!ordered.length) {
    for (const ext of platform?.formats || ['mp4', 'mp3']) push(ext);
  }
  return ordered.slice(0, 7);
}

/**
 * @param {object[]} rawFormats
 * @param {{ formats?: string[], platform?: object|null }} [options]
 */
export function qualitiesFromMetadata(rawFormats = [], options = {}) {
  const formats = options.formats || ['mp4', 'mp3'];
  const video = [{ id: 'best', label: 'Best available', sizeBytes: null }];
  const audio = [{ id: 'best', label: 'Best audio', sizeBytes: null }];
  const bestByHeight = new Map();
  const bestByAbr = new Map();

  for (const format of rawFormats) {
    if (!format || !format.format_id) continue;
    const vcodec = String(format.vcodec || '');
    const acodec = String(format.acodec || '');
    const height = Number(format.height) || 0;
    const abr = Number(format.abr) || 0;
    const ext = String(format.ext || '');
    const tbr = Number(format.tbr) || 0;
    const sizeBytes =
      Number(format.filesize) || Number(format.filesize_approx) || null;

    if (vcodec && vcodec !== 'none' && height > 0) {
      const previous = bestByHeight.get(height);
      if (!previous || tbr > previous.tbr) {
        bestByHeight.set(height, { format, vcodec, acodec, height, ext, tbr, sizeBytes });
      }
      continue;
    }
    if (
      acodec &&
      acodec !== 'none' &&
      (!vcodec || vcodec === 'none') &&
      abr > 0
    ) {
      const bucket = Math.round(abr);
      const previous = bestByAbr.get(bucket);
      if (!previous || tbr > previous.tbr) {
        bestByAbr.set(bucket, { format, abr, ext, tbr, sizeBytes });
      }
    }
  }

  const heights = [...bestByHeight.entries()].sort((a, b) => b[0] - a[0]).slice(0, 12);
  for (const [height, item] of heights) {
    const fps = Number(item.format.fps) || 0;
    const withAudio = item.acodec && item.acodec !== 'none';
    const id = withAudio
      ? item.format.format_id
      : `${item.format.format_id}+bestaudio/best`;
    video.push({
      id,
      label: `${height}p${fps >= 50 ? ` · ${Math.round(fps)}fps` : ''}${
        item.ext ? ` · ${item.ext}` : ''
      }`,
      height,
      extension: item.ext || '',
      bandwidth: item.tbr ? Math.round(item.tbr * 1000) : 0,
      sizeBytes: item.sizeBytes,
      formatId: item.format.format_id,
    });
  }

  const abrs = [...bestByAbr.entries()].sort((a, b) => b[0] - a[0]).slice(0, 8);
  for (const [abr, item] of abrs) {
    audio.push({
      id: item.format.format_id,
      label: `${abr} kbps${item.ext ? ` · ${item.ext}` : ''}`,
      bitrate: abr,
      extension: item.ext || '',
      sizeBytes: item.sizeBytes,
      formatId: item.format.format_id,
    });
  }

  const byFormat = {};
  for (const format of formats) {
    byFormat[format] = isAudioFormat(format) ? audio : video;
  }
  return { byFormat, video, audio };
}

/**
 * Qualities for the currently selected format.
 *
 * @param {object} source
 * @param {string} [format]
 */
export function qualitiesForFormat(source, format) {
  const map = source?.qualitiesByFormat;
  const selected = String(format || '').toLowerCase();
  if (map && Array.isArray(map[selected]) && map[selected].length) {
    return map[selected];
  }
  if (map) {
    const first = Object.values(map).find(
      (list) => Array.isArray(list) && list.length,
    );
    if (first) return first;
  }
  return Array.isArray(source?.qualities) ? source.qualities : [];
}

/**
 * Search providers that can be resolved headlessly by the native host.
 *
 * @param {{ includeAdult?: boolean }} [options]
 */
export function searchProviders(options = {}) {
  const includeAdult = !!options.includeAdult;
  return PLATFORMS.filter(
    (item) => item.search && (includeAdult || !item.adult),
  );
}

/**
 * Build native search targets for a query.
 *
 * @param {string} query
 * @param {{ includeAdult?: boolean, limit?: number }} [options]
 * @returns {{ id: string, label: string, category: string, url: string }[]}
 */
export function searchTargets(query, options = {}) {
  const text = String(query || '').trim();
  if (!text) return [];
  const limit = Math.max(1, Math.min(25, Number(options.limit) || 10));
  return searchProviders(options).map((item) => {
    const search = item.search;
    let url;
    if (search.kind === 'ytsearch') url = `ytsearch${limit}:${text}`;
    else if (search.kind === 'scsearch') url = `scsearch${limit}:${text}`;
    else url = search.url(text);
    return {
      id: item.id,
      label: item.label,
      category: item.category,
      url,
    };
  });
}

export default {
  PLATFORMS,
  PLATFORM_CATEGORIES,
  matchPlatform,
  isAudioFormat,
  defaultFormatFor,
  formatsFromMetadata,
  qualitiesFromMetadata,
  qualitiesForFormat,
  searchProviders,
  searchTargets,
};
