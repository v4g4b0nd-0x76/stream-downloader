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
 * Choose output format based on playlist segment type and user preference.
 *
 * Policy:
 *   - fMP4 streams → always .mp4 (concat). format 'ts' is ignored (not applicable).
 *   - TS streams   → .ts concat. format 'mp4' cannot be produced without a
 *                    transmuxer; we fall back to .ts and surface a warning.
 *
 * @param {'fmp4'|'ts'|'unknown'} segmentFormat
 * @param {'mp4'|'ts'|'auto'} preferred
 * @returns {{ format: 'mp4'|'ts', mimeType: string, extension: string, warning: string|null }}
 */
export function resolveOutputFormat(segmentFormat, preferred = 'auto') {
  if (segmentFormat === 'fmp4') {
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
    return {
      ...out,
      extension: resolved.extension,
      warning: resolved.warning,
    };
  }

  if (segmentFormat === 'ts') {
    const out = concatTs({ segments });
    return {
      ...out,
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
    base = last.replace(/\.(m3u8|m3u)$/i, '') || 'video';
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
