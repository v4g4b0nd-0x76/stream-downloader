/**
 * Shared HLS engine surface.
 *
 * The implementation lives in download/ so the extension and the CLI use the
 * same parser, segment fetcher, decryptor, muxer, and progress tracker.
 * Everything here is platform-neutral: callers inject fetch when needed and
 * receive a Blob, which a browser, Node, or server can persist.
 */

export {
  downloadHls,
  inspectPlaylist,
  resolveMediaPlaylist,
  segmentKey,
} from '../download/hls-downloader.js';

export {
  parseM3u8,
  parsePlaylist,
  fetchAndParsePlaylist,
  formatVariantLabel,
} from '../lib/m3u8-parser.js';

export { suggestFilename } from '../download/muxer.js';
