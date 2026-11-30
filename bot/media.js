/**
 * Media kind/mime classification shared by the downloader and compressor.
 */

import path from 'node:path';

const VIDEO_EXT = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv']);
const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac']);

const MIME = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  ts: 'video/mp2t',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
};

/**
 * @param {string} filename
 * @returns {{ kind: 'video'|'audio'|'document', mime: string, ext: string }}
 */
export function mediaMeta(filename) {
  const ext = path.extname(String(filename || '')).slice(1).toLowerCase();
  if (VIDEO_EXT.has(ext)) return { kind: 'video', mime: MIME[ext], ext };
  if (AUDIO_EXT.has(ext)) return { kind: 'audio', mime: MIME[ext], ext };
  return { kind: 'document', mime: MIME[ext] || 'application/octet-stream', ext };
}

export default { mediaMeta };
