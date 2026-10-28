/**
 * Remux / concatenate helpers for HLS downloads.
 *
 * Supported (zero-dependency, safest):
 *   A) fMP4/CMAF: init segment + media segments → valid fragmented .mp4 Blob
 *   B) MPEG-TS:   concatenate .ts segments → single .ts Blob (VLC-safe)
 *
 * MP4 remux from MPEG-TS without ffmpeg is intentionally NOT implemented here.
 * A full transmuxer (e.g. mux.js) would be needed for TS→MP4; vendoring that is
 * heavy and error-prone for arbitrary streams. UI should label outputs as:
 *   - "MP4 (fragmented HLS)" for fMP4 concat
 *   - "MPEG-TS" for TS concat
 */

/**
 * @param {BlobPart[]} parts
 * @param {string} mimeType
 * @returns {Blob}
 */
export function partsToBlob(parts, mimeType) {
  return new Blob(parts.filter(Boolean), { type: mimeType });
}

/**
 * Concatenate fMP4 init + media segments into a playable fragmented MP4.
 * Order: [init?, ...mediaSegments] — init MUST come first when present.
 *
 * @param {object} options
 * @param {ArrayBuffer|null} [options.init]
 * @param {ArrayBuffer[]} options.segments
 * @returns {{ blob: Blob, mimeType: string, format: 'mp4', bytes: number }}
 */
export function concatFmp4({ init = null, segments }) {
  /** @type {BlobPart[]} */
  const parts = [];
  let bytes = 0;

  if (init && init.byteLength > 0) {
    parts.push(init);
    bytes += init.byteLength;
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg || seg.byteLength === 0) {
      throw new Error(`Missing fMP4 segment at index ${i} — refusing incomplete file`);
    }
    parts.push(seg);
    bytes += seg.byteLength;
  }

  if (parts.length === 0) {
    throw new Error('No fMP4 data to concatenate');
  }

  const mimeType = 'video/mp4';
  return {
    blob: partsToBlob(parts, mimeType),
    mimeType,
    format: 'mp4',
    bytes,
  };
}

/**
 * Concatenate MPEG-TS segments into a single .ts file.
 * Players like VLC play this reliably. Browsers often do not natively play .ts.
 *
 * @param {object} options
 * @param {ArrayBuffer[]} options.segments
 * @returns {{ blob: Blob, mimeType: string, format: 'ts', bytes: number }}
 */
export function concatTs({ segments }) {
  /** @type {BlobPart[]} */
  const parts = [];
  let bytes = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg || seg.byteLength === 0) {
      throw new Error(`Missing MPEG-TS segment at index ${i} — refusing incomplete file`);
    }
    parts.push(seg);
    bytes += seg.byteLength;
  }

  if (parts.length === 0) {
    throw new Error('No MPEG-TS data to concatenate');
  }

  const mimeType = 'video/mp2t';
  return {
    blob: partsToBlob(parts, mimeType),
    mimeType,
    format: 'ts',
    bytes,
  };
}

/**
 * Sniff audio magic bytes to avoid corrupting AAC or Opus files with an .mp3 extension.
 * @param {Uint8Array} [firstChunk]
 * @param {string} [rawMime]
 * @param {string} [requestedFormat='auto']
 * @returns {{ format: string, extension: string, mimeType: string, warning?: string }}
 */
export function resolveAudioContainer(firstChunk = new Uint8Array(0), rawMime = '', requestedFormat = 'auto') {
  const isWebM =
    firstChunk.length >= 4 &&
    firstChunk[0] === 0x1a &&
    firstChunk[1] === 0x45 &&
    firstChunk[2] === 0xdf &&
    firstChunk[3] === 0xa3;

  const isIsoBmff =
    firstChunk.length >= 8 &&
    ((firstChunk[4] === 0x66 && firstChunk[5] === 0x74 && firstChunk[6] === 0x79 && firstChunk[7] === 0x70) ||
      /ftyp/i.test(new TextDecoder('latin1').decode(firstChunk.slice(0, 32))));

  // True MP3:
  // 1) ID3 header: 'ID3' (0x49 0x44 0x33)
  // 2) Frame sync: 11 bits set (0xFF 0xEx/0xFx), with Layer III bits (bits 2-1 of byte 1 === 01, i.e., byte1 & 0x06 === 0x02)
  const isId3 =
    firstChunk.length >= 3 &&
    firstChunk[0] === 0x49 &&
    firstChunk[1] === 0x44 &&
    firstChunk[2] === 0x33;

  const isMpegLayer3Frame =
    firstChunk.length >= 2 &&
    firstChunk[0] === 0xff &&
    (firstChunk[1] & 0xfe) >= 0xe2 &&
    (firstChunk[1] & 0x06) === 0x02;

  const isTrueMp3 = isId3 || isMpegLayer3Frame;

  // AAC ADTS:
  // Starts with 0xFF, sync bits 0xF0, and Layer bits must be 00 (byte1 & 0x06 === 0x00)
  const isAdtsAac =
    firstChunk.length >= 2 &&
    firstChunk[0] === 0xff &&
    (firstChunk[1] & 0xf6) === 0xf0 &&
    (firstChunk[1] & 0x06) === 0x00;

  if (isTrueMp3) {
    return { format: 'mp3', extension: 'mp3', mimeType: 'audio/mpeg' };
  }

  if (isIsoBmff || /audio\/mp4/i.test(rawMime)) {
    return {
      format: 'm4a',
      extension: 'm4a',
      mimeType: 'audio/mp4',
      warning:
        requestedFormat === 'mp3'
          ? 'Saved as M4A (AAC audio). QuickTime and VLC play this natively.'
          : undefined,
    };
  }

  if (isAdtsAac || /audio\/aac/i.test(rawMime)) {
    return {
      format: 'aac',
      extension: 'aac',
      mimeType: 'audio/aac',
      warning:
        requestedFormat === 'mp3'
          ? 'Saved as AAC (.aac) because stream is raw AAC. QuickTime and VLC play this natively.'
          : undefined,
    };
  }

  if (isWebM || /audio\/webm/i.test(rawMime)) {
    return {
      format: 'opus',
      extension: 'opus',
      mimeType: 'audio/webm',
      warning:
        requestedFormat === 'mp3'
          ? 'Saved as Opus audio. QuickTime and VLC play this natively.'
          : undefined,
    };
  }

  if (requestedFormat === 'm4a') {
    return { format: 'm4a', extension: 'm4a', mimeType: 'audio/mp4' };
  }
  if (requestedFormat === 'aac') {
    return { format: 'aac', extension: 'aac', mimeType: 'audio/aac' };
  }
  if (requestedFormat === 'mp3') {
    return { format: 'mp3', extension: 'mp3', mimeType: 'audio/mpeg' };
  }
  return { format: 'm4a', extension: 'm4a', mimeType: 'audio/mp4' };
}

/**
 * Choose output format based on playlist segment type and user preference.
 *
 * Policy:
 *   - fMP4 streams → always .mp4 (concat). format 'ts' is ignored (not applicable).
 *   - TS streams   → .ts concat. format 'mp4' cannot be produced without a
 *                    transmuxer; we fall back to .ts and surface a warning.
 *
 * @param {'fmp4'|'ts'|'unknown'} segmentFormat
 * @param {'mp4'|'ts'|'auto'} preferred
 * @returns {{ format: 'mp4'|'ts'|'m4a', mimeType: string, extension: string, warning: string|null }}
 */
export function resolveOutputFormat(segmentFormat, preferred = 'auto') {
  const isAudioPreferred = preferred === 'mp3' || preferred === 'm4a' || preferred === 'aac';

  if (segmentFormat === 'fmp4') {
    if (isAudioPreferred) {
      return {
        format: 'm4a',
        mimeType: 'audio/mp4',
        extension: 'm4a',
        warning:
          preferred === 'mp3'
            ? 'fMP4 AAC audio is saved as .m4a so QuickTime and mobile players can play it natively.'
            : null,
      };
    }
    return {
      format: 'mp4',
      mimeType: 'video/mp4',
      extension: 'mp4',
      warning:
        preferred === 'ts'
          ? 'fMP4 streams are saved as .mp4 (fragmented); .ts is not applicable.'
          : null,
    };
  }

  if (segmentFormat === 'ts') {
    if (isAudioPreferred) {
      return {
        format: 'ts',
        mimeType: 'video/mp2t',
        extension: 'ts',
        warning:
          'Stream is MPEG-TS. Saved as .ts (playable in VLC and QuickTime with MPEG-TS support).',
      };
    }
    if (preferred === 'mp4') {
      return {
        format: 'ts',
        mimeType: 'video/mp2t',
        extension: 'ts',
        warning:
          'MPEG-TS → MP4 remux requires a transmuxer (not bundled). Saving as .ts instead.',
      };
    }
    return {
      format: 'ts',
      mimeType: 'video/mp2t',
      extension: 'ts',
      warning: null,
    };
  }

  if (preferred === 'mp3') {
    return {
      format: 'mp3',
      mimeType: 'audio/mpeg',
      extension: 'mp3',
      warning: null,
    };
  }

  if (preferred === 'm4a' || preferred === 'aac') {
    return {
      format: 'm4a',
      mimeType: 'audio/mp4',
      extension: 'm4a',
      warning: null,
    };
  }

  if (preferred === 'mp4') {
    return {
      format: 'mp4',
      mimeType: 'video/mp4',
      extension: 'mp4',
      warning: 'Segment format unknown; concatenated bytes saved as .mp4.',
    };
  }
  return {
    format: 'ts',
    mimeType: 'application/octet-stream',
    extension: 'bin',
    warning: 'Segment format unknown; concatenated bytes saved as .bin.',
  };
}

/**
 * Build the final blob for a completed download.
 *
 * @param {object} options
 * @param {'fmp4'|'ts'|'unknown'} options.segmentFormat
 * @param {'mp4'|'ts'|'auto'} [options.preferred]
 * @param {ArrayBuffer|null} [options.init]
 * @param {ArrayBuffer[]} options.segments
 */
export function buildOutput({
  segmentFormat,
  preferred = 'auto',
  init = null,
  segments,
}) {
  const resolved = resolveOutputFormat(segmentFormat, preferred);

  if (segmentFormat === 'fmp4') {
    const out = concatFmp4({ init, segments });
    const isAudio = resolved.format === 'm4a';
    return {
      ...out,
      format: resolved.format,
      mimeType: isAudio ? 'audio/mp4' : out.mimeType,
      extension: resolved.extension,
      warning: resolved.warning,
    };
  }

  if (segmentFormat === 'ts') {
    const out = concatTs({ segments });
    return {
      ...out,
      format: resolved.format,
      extension: resolved.extension,
      warning: resolved.warning,
    };
  }

  const parts = [];
  let bytes = 0;
  if (init?.byteLength) {
    parts.push(init);
    bytes += init.byteLength;
  }
  for (const s of segments) {
    if (s?.byteLength) {
      parts.push(s);
      bytes += s.byteLength;
    }
  }
  if (!parts.length) throw new Error('No media data to assemble');

  return {
    blob: partsToBlob(parts, resolved.mimeType),
    mimeType: resolved.mimeType,
    format: resolved.format,
    extension: resolved.extension,
    bytes,
    warning: resolved.warning,
  };
}

/**
 * Suggest a download filename from a playlist URL.
 * @param {string} url
 * @param {string} extension
 * @returns {string}
 */
export function suggestFilename(url, extension) {
  let base = 'video';
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop() || 'video';
    base = last.replace(/\.(m3u8|m3u|mp4|webm|ts|m4s|mp3|m4a)$/i, '') || 'video';
    base = base.replace(/[^\w.\-]+/g, '_').slice(0, 80) || 'video';
  } catch {
    // keep default
  }
  const ext = extension.replace(/^\./, '');
  return `${base}.${ext}`;
}

export default {
  concatFmp4,
  concatTs,
  buildOutput,
  resolveOutputFormat,
  suggestFilename,
  partsToBlob,
};
