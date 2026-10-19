/**
 * HLS M3U8 playlist parser (master + media).
 * Resolves relative URIs against a base URL and detects encryption.
 */

/**
 * @typedef {{
 *   bandwidth?: number,
 *   averageBandwidth?: number,
 *   resolution?: string,
 *   codecs?: string,
 *   url: string,
 *   name?: string,
 *   label?: string,
 * }} Variant
 * @typedef {{
 *   method: string,
 *   uri?: string,
 *   ivHex?: string|null,
 *   mediaSequence: number,
 * }} SegmentKey
 * @typedef {{
 *   url: string,
 *   duration: number,
 *   mediaSequence?: number,
 *   byteRange?: { length: number, offset?: number },
 *   key?: SegmentKey|null,
 * }} Segment
 * @typedef {{
 *   type: 'master' | 'media',
 *   url?: string,
 *   variants: Variant[],
 *   segments: Segment[],
 *   targetDuration?: number,
 *   mediaSequence?: number,
 *   isLive: boolean,
 *   hasEndlist: boolean,
 *   initSegment?: { url: string, byteRange?: { length: number, offset?: number }, key?: SegmentKey|null },
 *   encrypted: boolean,
 *   encryptionMethod?: string | null,
 *   supportsAes128?: boolean,
 *   segmentFormat: 'fmp4' | 'ts' | 'unknown',
 *   mediaGroups?: Record<string, Array<Record<string, string>>>
 * }} ParsedPlaylist
 */

/**
 * Parse HLS IV attribute (0x… hex) into a normalized 32-char hex string.
 * @param {string} [raw]
 * @returns {string|null}
 */
export function normalizeIvHex(raw) {
  if (!raw) return null;
  let h = String(raw).trim().replace(/^0x/i, '').replace(/\s/g, '');
  if (!/^[0-9a-fA-F]+$/.test(h)) return null;
  if (h.length > 32) h = h.slice(-32);
  return h.padStart(32, '0').toLowerCase();
}

/**
 * Default IV from media sequence number (128-bit big-endian).
 * @param {number} seq
 * @returns {Uint8Array}
 */
export function mediaSequenceToIv(seq) {
  const iv = new Uint8Array(16);
  const view = new DataView(iv.buffer);
  const n = Number(seq) || 0;
  // high 64 bits stay 0 for typical sequence numbers
  view.setUint32(8, Math.floor(n / 0x100000000) >>> 0, false);
  view.setUint32(12, n >>> 0, false);
  return iv;
}

/**
 * @param {string|null|undefined} ivHex
 * @param {number} mediaSequence
 * @returns {Uint8Array}
 */
export function resolveSegmentIv(ivHex, mediaSequence) {
  if (ivHex) {
    const hex = normalizeIvHex(ivHex);
    if (hex) {
      const out = new Uint8Array(16);
      for (let i = 0; i < 16; i++) {
        out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return out;
    }
  }
  return mediaSequenceToIv(mediaSequence);
}

/**
 * Resolve a possibly-relative URI against a playlist base URL.
 * @param {string} uri
 * @param {string} baseUrl
 * @returns {string}
 */
export function resolveUrl(uri, baseUrl) {
  if (!uri) return uri;
  try {
    return new URL(uri, baseUrl).href;
  } catch {
    return uri;
  }
}

/**
 * Parse attribute list from an EXT tag value, e.g.
 * `BANDWIDTH=1280000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"`
 * @param {string} attrs
 * @returns {Record<string, string>}
 */
export function parseAttributes(attrs) {
  /** @type {Record<string, string>} */
  const result = {};
  if (!attrs) return result;

  const re = /([A-Z0-9-]+)=("(?:[^"]*)"|[^,]*)/gi;
  let match;
  while ((match = re.exec(attrs)) !== null) {
    let value = match[2];
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    result[match[1].toUpperCase()] = value;
  }
  return result;
}

/**
 * Human-readable quality label, e.g. "1080p · 5.2 Mbps"
 * @param {{ bandwidth?: number, averageBandwidth?: number, resolution?: string, name?: string }} variant
 * @returns {string}
 */
export function formatVariantLabel(variant) {
  const parts = [];

  if (variant.resolution) {
    const h = variant.resolution.split('x')[1];
    if (h) parts.push(`${h}p`);
  } else if (variant.name) {
    parts.push(variant.name);
  }

  const bw = variant.averageBandwidth || variant.bandwidth;
  if (bw) {
    const mbps = bw / 1e6;
    parts.push(mbps >= 1 ? `${mbps.toFixed(1)} Mbps` : `${Math.round(bw / 1e3)} kbps`);
  }

  return parts.length ? parts.join(' · ') : 'Unknown';
}

/**
 * @param {string} uri
 * @returns {boolean}
 */
export function looksLikeFmp4(uri) {
  const path = (uri || '').split('?')[0].toLowerCase();
  return (
    path.endsWith('.m4s') ||
    path.endsWith('.mp4') ||
    path.endsWith('.m4a') ||
    path.endsWith('.m4v') ||
    path.endsWith('.cmfv') ||
    path.endsWith('.cmfa')
  );
}

/**
 * @param {string} uri
 * @returns {boolean}
 */
export function looksLikeTs(uri) {
  const path = (uri || '').split('?')[0].toLowerCase();
  return path.endsWith('.ts') || path.endsWith('.m2ts') || path.endsWith('.mts');
}

/**
 * Parse `#EXT-X-BYTERANGE:n[@o]` into `{ length, offset? }`.
 * @param {string} value
 * @returns {{ length: number, offset?: number } | undefined}
 */
function parseByteRange(value) {
  if (!value) return undefined;
  const [lengthStr, offsetStr] = value.trim().split('@');
  const length = Number.parseInt(lengthStr, 10);
  if (!Number.isFinite(length)) return undefined;
  /** @type {{ length: number, offset?: number }} */
  const range = { length };
  if (offsetStr !== undefined && offsetStr !== '') {
    const offset = Number.parseInt(offsetStr, 10);
    if (Number.isFinite(offset)) range.offset = offset;
  }
  return range;
}

/**
 * Parse an M3U8 master or media playlist.
 *
 * @param {string} text - Raw playlist body
 * @param {string} baseUrl - Absolute URL of the playlist (for resolving relative URIs)
 * @returns {ParsedPlaylist}
 */
export function parsePlaylist(text, baseUrl) {
  const lines = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  /** @type {Variant[]} */
  const variants = [];
  /** @type {Segment[]} */
  const segments = [];
  /** @type {Record<string, Array<Record<string, string>>>} */
  const mediaGroups = {};

  let targetDuration;
  let mediaSequence = 0;
  let hasEndList = false;
  let playlistType = null;
  let encrypted = false;
  /** @type {string|null} */
  let encryptionMethod = null;
  let supportsAes128 = false;
  let hasUnsupportedCrypto = false;
  /** @type {{ url: string, byteRange?: { length: number, offset?: number }, key?: SegmentKey|null } | undefined} */
  let initSegment;

  /** @type {{ method: string, uri?: string, ivHex?: string|null } | null} */
  let currentKey = null;
  /** Absolute media sequence for the next segment */
  let nextMediaSequence = 0;

  /** Pending STREAM-INF attrs waiting for the next URI line */
  let pendingStreamInf = null;
  /** Pending EXTINF duration waiting for the next URI line */
  let pendingExtinf = null;
  /** Pending BYTERANGE for the next segment */
  let pendingByteRange = null;
  /** Running offset for relative byte ranges (no @offset) */
  let lastByteRangeEnd = 0;

  let isMaster = false;

  for (const line of lines) {
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        isMaster = true;
        pendingStreamInf = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
        continue;
      }

      if (line.startsWith('#EXT-X-MEDIA:')) {
        isMaster = true;
        const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
        const type = attrs.TYPE || 'UNKNOWN';
        if (!mediaGroups[type]) mediaGroups[type] = [];
        const entry = { ...attrs };
        if (attrs.URI) {
          entry.URI = resolveUrl(attrs.URI, baseUrl);
        }
        mediaGroups[type].push(entry);

        // Alternate video renditions with URI also become variants
        if (attrs.URI && type === 'VIDEO') {
          variants.push({
            bandwidth: attrs.BANDWIDTH ? Number.parseInt(attrs.BANDWIDTH, 10) : undefined,
            resolution: attrs.RESOLUTION,
            codecs: attrs.CODECS,
            url: resolveUrl(attrs.URI, baseUrl),
            name: attrs.NAME || attrs['GROUP-ID'] || type,
          });
        }
        continue;
      }

      if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
        continue;
      }

      if (line.startsWith('#EXTINF:')) {
        const body = line.slice('#EXTINF:'.length);
        const comma = body.indexOf(',');
        const durationStr = comma === -1 ? body : body.slice(0, comma);
        pendingExtinf = Number.parseFloat(durationStr);
        continue;
      }

      if (line.startsWith('#EXT-X-BYTERANGE:')) {
        pendingByteRange = parseByteRange(line.slice('#EXT-X-BYTERANGE:'.length));
        continue;
      }

      if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
        if (attrs.URI) {
          initSegment = { url: resolveUrl(attrs.URI, baseUrl) };
          if (attrs.BYTERANGE) {
            initSegment.byteRange = parseByteRange(attrs.BYTERANGE);
          }
          if (currentKey) {
            initSegment.key = {
              method: currentKey.method,
              uri: currentKey.uri,
              ivHex: currentKey.ivHex,
              mediaSequence: nextMediaSequence,
            };
          }
        }
        continue;
      }

      if (line.startsWith('#EXT-X-KEY:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
        const method = (attrs.METHOD || '').toUpperCase();
        if (!method || method === 'NONE') {
          currentKey = null;
          continue;
        }
        encrypted = true;
        encryptionMethod = method;
        if (method === 'AES-128') {
          supportsAes128 = true;
          currentKey = {
            method,
            uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : undefined,
            ivHex: normalizeIvHex(attrs.IV),
          };
        } else {
          // SAMPLE-AES / SAMPLE-AES-CTR / etc. — not decryptable here
          hasUnsupportedCrypto = true;
          currentKey = { method, uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : undefined, ivHex: normalizeIvHex(attrs.IV) };
        }
        continue;
      }

      if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        targetDuration = Number.parseInt(line.slice('#EXT-X-TARGETDURATION:'.length), 10);
        continue;
      }

      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSequence = Number.parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
        nextMediaSequence = mediaSequence;
        continue;
      }

      if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
        playlistType = line.slice('#EXT-X-PLAYLIST-TYPE:'.length).trim().toUpperCase();
        continue;
      }

      if (line === '#EXT-X-ENDLIST') {
        hasEndList = true;
        continue;
      }

      // Other tags (#EXTM3U, #EXT-X-VERSION, #EXT-X-DISCONTINUITY, etc.)
      continue;
    }

    // URI line
    const url = resolveUrl(line, baseUrl);

    if (pendingStreamInf) {
      const attrs = pendingStreamInf;
      /** @type {Variant} */
      const variant = {
        bandwidth: attrs.BANDWIDTH ? Number.parseInt(attrs.BANDWIDTH, 10) : undefined,
        averageBandwidth: attrs['AVERAGE-BANDWIDTH']
          ? Number.parseInt(attrs['AVERAGE-BANDWIDTH'], 10)
          : undefined,
        resolution: attrs.RESOLUTION,
        codecs: attrs.CODECS,
        url,
        name:
          attrs.NAME ||
          attrs.RESOLUTION ||
          (attrs.BANDWIDTH ? `${attrs.BANDWIDTH}bps` : undefined),
      };
      variant.label = formatVariantLabel(variant);
      variants.push(variant);
      pendingStreamInf = null;
      continue;
    }

    if (pendingExtinf !== null) {
      /** @type {Segment} */
      const segment = {
        url,
        duration: pendingExtinf,
        mediaSequence: nextMediaSequence,
      };

      if (pendingByteRange) {
        const range = { ...pendingByteRange };
        if (range.offset === undefined) {
          range.offset = lastByteRangeEnd;
        }
        lastByteRangeEnd = range.offset + range.length;
        segment.byteRange = range;
        pendingByteRange = null;
      }

      if (currentKey) {
        segment.key = {
          method: currentKey.method,
          uri: currentKey.uri,
          ivHex: currentKey.ivHex,
          mediaSequence: nextMediaSequence,
        };
      }

      segments.push(segment);
      nextMediaSequence += 1;
      pendingExtinf = null;
    }
  }

  // Deduplicate variants (STREAM-INF + MEDIA may overlap)
  const seen = new Set();
  const uniqueVariants = variants.filter((v) => {
    if (seen.has(v.url)) return false;
    seen.add(v.url);
    return true;
  });

  uniqueVariants.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));

  const type = isMaster || uniqueVariants.length > 0 ? 'master' : 'media';
  const isLive =
    type === 'media' && !hasEndList && playlistType !== 'VOD' && segments.length > 0;

  /** @type {'fmp4'|'ts'|'unknown'} */
  let segmentFormat = 'unknown';
  if (initSegment) {
    segmentFormat = 'fmp4';
  } else if (segments.length > 0) {
    const sample = segments[0].url;
    if (looksLikeFmp4(sample)) segmentFormat = 'fmp4';
    else if (looksLikeTs(sample)) segmentFormat = 'ts';
  }

  // Ensure labels on all variants (MEDIA-derived ones may lack them)
  for (const v of uniqueVariants) {
    if (!v.label) v.label = formatVariantLabel(v);
  }

  /** @type {ParsedPlaylist} */
  const result = {
    type,
    url: baseUrl,
    variants: uniqueVariants,
    segments,
    isLive,
    hasEndlist: hasEndList,
    encrypted,
    encryptionMethod: encrypted ? encryptionMethod : null,
    supportsAes128: encrypted ? supportsAes128 && !hasUnsupportedCrypto : false,
    segmentFormat,
    mediaSequence,
  };

  if (targetDuration !== undefined) result.targetDuration = targetDuration;
  if (initSegment) result.initSegment = initSegment;
  if (Object.keys(mediaGroups).length > 0) result.mediaGroups = mediaGroups;

  return result;
}

/**
 * Alias matching download engine naming.
 * @param {string} text
 * @param {string} [baseUrl='']
 * @returns {ParsedPlaylist}
 */
export function parseM3u8(text, baseUrl = '') {
  if (!text || typeof text !== 'string') {
    throw new Error('Playlist text is empty or invalid');
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith('#EXTM3U')) {
    throw new Error('Not a valid HLS playlist (missing #EXTM3U)');
  }
  return parsePlaylist(text, baseUrl);
}

/**
 * Fetch and parse a playlist URL.
 * @param {string} url
 * @param {typeof fetch} [fetchImpl=fetch]
 * @param {AbortSignal} [signal]
 * @returns {Promise<ParsedPlaylist>}
 */
export async function fetchAndParsePlaylist(url, fetchImpl = fetch, signal) {
  const res = await fetchImpl(url, { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch playlist (${res.status}): ${url}`);
  }
  const text = await res.text();
  return parseM3u8(text, url);
}

export default parsePlaylist;
