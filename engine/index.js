/**
 * Stream Save shared engine (isomorphic).
 *
 * Used by the browser extension and the Node CLI/TUI. A future web server can
 * import this same module, inject its own fetch/headers, and persist the Blob.
 *
 * Platform-specific pieces intentionally live outside this file:
 *   - engine/native-node.js   Node adapter for the Python native bridge
 *   - background.js           extension orchestration/storage/network detection
 *   - popup/                  extension UI
 *   - cli/ + bin/             terminal UI
 */

export {
  inspectSource,
  pickQuality,
  pickQualityFrom,
  pickFormat,
  pickSpotifyBitrate,
  isYouTubeUrl,
} from './source.js';

export {
  searchSources,
  normalizeSearchResults,
  searchTargetsFor,
} from './search.js';

export {
  PLATFORMS,
  PLATFORM_CATEGORIES,
  matchPlatform,
  qualitiesForFormat,
} from '../lib/platforms.js';

export {
  downloadHls,
  inspectPlaylist,
  resolveMediaPlaylist,
  segmentKey,
  parseM3u8,
  parsePlaylist,
  fetchAndParsePlaylist,
  formatVariantLabel,
  suggestFilename,
} from './hls.js';

export {
  probeProgressive,
  openProgressive,
  downloadProgressive,
  suggestProgressiveFilename,
  inferMediaExtension,
  isMediaContentType,
  isHlsContentType,
} from './progressive.js';

export {
  formatBytes,
  formatBitrate,
  formatSpeed,
  formatDuration,
  formatClock,
  truncate,
} from './format.js';

export {
  classifyMediaRequest,
  isSpotifyMediaHost,
  detectionRank,
  cleanMediaUrl,
  cleanYoutubeWatchUrl,
  extractYoutubeVideoId,
  extractYoutubePlaylistId,
  canonicalYoutubePlaylistUrl,
  createYoutubeVariants,
} from '../lib/smart-detect.js';

export {
  extractPageMedia,
  qualityFromUrl,
  pageMediaId,
} from '../lib/page-media.js';

export {
  listPlaylist,
  normalizePlaylistEntries,
  isPlaylistSource,
} from './playlist.js';

export {
  parseSpotifyUrl,
  spotifyLabel,
  createSpotifyFormats,
  createSpotifyBitrates,
} from '../lib/spotify.js';

export {
  parseHumanDuration,
  estimateHlsBytes,
  estimateSpotifyBytes,
} from '../lib/size.js';
