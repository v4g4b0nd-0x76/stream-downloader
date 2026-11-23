/**
 * Spotify URL and option helpers (no browser APIs).
 *
 * Audio is never fetched from Spotify. spotDL resolves Spotify metadata,
 * cover art and tags, then matches the audio through YouTube/YouTube Music.
 */

export const SPOTIFY_TYPES = Object.freeze(['track', 'album', 'playlist', 'artist']);

/**
 * @param {string} type
 */
export function spotifyLabel(type) {
  switch (type) {
    case 'track':
      return 'Track';
    case 'album':
      return 'Album';
    case 'playlist':
      return 'Playlist';
    case 'artist':
      return 'Artist';
    default:
      return 'Music';
  }
}

/**
 * Parse an open.spotify.com URL or spotify: URI.
 * @param {string} input
 * @returns {{ type: string, id: string, url: string } | null}
 */
export function parseSpotifyUrl(input) {
  if (!input || typeof input !== 'string') return null;

  const uri = input.trim().match(/^spotify:(track|album|playlist|artist):([A-Za-z0-9]+)$/i);
  if (uri) {
    const type = uri[1].toLowerCase();
    return { type, id: uri[2], url: `https://open.spotify.com/${type}/${uri[2]}` };
  }

  try {
    const parsed = new URL(input);
    if (!/(^|\.)spotify\.com$/i.test(parsed.hostname)) return null;
    const match = parsed.pathname.match(/\/(track|album|playlist|artist)\/([A-Za-z0-9]+)/i);
    if (!match) return null;
    const type = match[1].toLowerCase();
    const id = match[2];
    return { type, id, url: `https://open.spotify.com/${type}/${id}` };
  } catch {
    return null;
  }
}

/**
 * @returns {string[]}
 */
export function createSpotifyFormats() {
  return ['mp3', 'm4a', 'opus', 'flac'];
}

/**
 * @param {string} [format]
 * @param {boolean} [hasCookies] YouTube Music Premium cookies file configured
 * @returns {{ value: string, label: string }[]}
 */
export function createSpotifyBitrates(format = 'mp3', hasCookies = false) {
  if (format === 'flac') {
    return [{ value: 'auto', label: 'Lossless' }];
  }
  const options = [{ value: '128k', label: '128 kbps (standard)' }];
  if (hasCookies) {
    options.push({ value: '256k', label: '256 kbps (Premium cookies)' });
  }
  options.push({ value: 'auto', label: 'Match source' });
  return options;
}

/**
 * Filename template passed to spotDL.
 * Playlists get a title + position suffix; singles/albums stay artist - title.
 * @param {string} [type]
 */
export function spotifyOutputTemplate(type = 'track') {
  if (type === 'playlist') {
    return '{title} [{list-position}].{output-ext}';
  }
  return '{artists} - {title}.{output-ext}';
}

export default {
  SPOTIFY_TYPES,
  spotifyLabel,
  parseSpotifyUrl,
  createSpotifyFormats,
  createSpotifyBitrates,
  spotifyOutputTemplate,
};
