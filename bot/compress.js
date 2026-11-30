/**
 * Compress a downloaded file to fit Telegram's cloud Bot API upload limit.
 *
 * Audio is re-encoded to MP3 at the highest bitrate that fits; video is
 * re-encoded to H.264/AAC at a reduced resolution and bitrate. ffmpeg (already
 * required for YouTube/Spotify) does the work. A local Bot API server removes
 * the 50 MB cap entirely — see TELEGRAM_API_BASE.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { mediaMeta } from './media.js';

/**
 * Resolve ffmpeg lazily: standalone binaries set FFMPEG_BIN to a sibling
 * executable after module evaluation.
 * @returns {string}
 */
function ffmpegBin() {
  return process.env.FFMPEG_BIN || 'ffmpeg';
}

/**
 * @param {string} text
 * @returns {number} seconds, 0 when unknown
 */
export function parseDurationText(text) {
  const match = String(text || '').match(
    /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/,
  );
  if (!match) return 0;
  return (
    Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  );
}

/**
 * Highest MP3 bitrate that should fit a duration into maxBytes.
 *
 * @param {number} durationSec
 * @param {number} maxBytes
 * @returns {number} kbps
 */
export function planAudioBitrate(durationSec, maxBytes) {
  const target = Math.floor(maxBytes * 0.92);
  if (!(durationSec > 0)) return 96;
  const kbps = Math.floor((target * 8) / durationSec / 1000);
  return Math.max(32, Math.min(320, kbps));
}

/**
 * @param {number} kbps
 * @returns {number} height
 */
export function heightForBitrate(kbps) {
  if (kbps >= 900) return 720;
  if (kbps >= 450) return 480;
  if (kbps >= 220) return 360;
  return 240;
}

/**
 * Video and audio bitrate budgets that fit maxBytes.
 *
 * @param {number} durationSec
 * @param {number} maxBytes
 * @returns {{ videoKbps: number, audioKbps: number }}
 */
export function planVideoBitrate(durationSec, maxBytes) {
  const target = Math.floor(maxBytes * 0.92);
  const total =
    durationSec > 0
      ? Math.floor((target * 8) / durationSec / 1000)
      : 400;
  const audioKbps = total >= 160 ? 64 : total >= 96 ? 48 : 32;
  return {
    videoKbps: Math.max(20, Math.min(2500, total - audioKbps)),
    audioKbps,
  };
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCapture(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-65536);
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-65536);
    });
    child.on('error', (err) => {
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', onAbort);
      if (options.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      resolve({ code: Number(code) || 0, stdout, stderr });
    });
  });
}

/**
 * @param {string[]} args
 * @param {AbortSignal} [signal]
 */
async function runFfmpeg(args, signal) {
  const result = await runCapture(ffmpegBin(), args, { signal });
  if (result.code !== 0) {
    const detail = result.stderr
      .split('\n')
      .filter(Boolean)
      .slice(-1)[0];
    throw new Error(detail || `ffmpeg exited ${result.code}`);
  }
}

/**
 * @param {string} file
 * @param {AbortSignal} [signal]
 * @returns {Promise<number>} seconds
 */
export async function probeDuration(file, signal) {
  const result = await runCapture(
    ffmpegBin(),
    ['-hide_banner', '-i', file],
    { signal },
  );
  return parseDurationText(result.stderr);
}

/**
 * @param {string} file
 * @returns {Promise<number>}
 */
async function sizeOf(file) {
  try {
    return (await fs.promises.stat(file)).size;
  } catch {
    return 0;
  }
}

/**
 * @param {number} value
 * @param {number} [min]
 * @returns {number[]}
 */
function attemptsDown(value, min = 32) {
  const values = [1, 0.8, 0.65, 0.5, 0.35].map((factor) =>
    Math.max(min, Math.floor(value * factor)),
  );
  return [...new Set(values)];
}

/**
 * Compress a file to fit maxBytes.
 *
 * @param {object} options
 * @param {{ path: string, filename: string, bytes: number, kind?: string }} options.file
 * @param {number} options.maxBytes
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ path: string, filename: string, bytes: number, kind: string, mime: string, ext: string, compacted: boolean }>}
 */
export async function compactToFit({ file, maxBytes, signal }) {
  const current = await sizeOf(file.path);
  const meta = mediaMeta(file.path);
  if (current > 0 && current <= maxBytes) {
    return {
      ...meta,
      path: file.path,
      filename: path.basename(file.path),
      bytes: current,
      compacted: false,
    };
  }

  const duration = await probeDuration(file.path, signal);
  const dir = path.dirname(file.path);
  const stem = path.basename(file.path, path.extname(file.path));
  const ext = path.extname(file.path).slice(1).toLowerCase();
  const isAudioSource = meta.kind === 'audio';
  const isVideoSource = meta.kind === 'video' || ext === 'ts';

  if (!isAudioSource && !isVideoSource) {
    throw new Error('this file type cannot be compressed');
  }

  if (isAudioSource) {
    const planned = planAudioBitrate(duration, maxBytes);
    const out = path.join(dir, `${stem}.compact.mp3`);
    for (const kbps of attemptsDown(planned).filter((rate) => rate <= 320)) {
      await fs.promises.rm(out, { force: true });
      await runFfmpeg(
        [
          '-y',
          '-i',
          file.path,
          '-vn',
          '-c:a',
          'libmp3lame',
          '-b:a',
          `${kbps}k`,
          '-ar',
          '44100',
          '-ac',
          '2',
          out,
        ],
        signal,
      );
      const bytes = await sizeOf(out);
      if (bytes > 0 && bytes <= maxBytes) {
        return {
          kind: 'audio',
          mime: 'audio/mpeg',
          ext: 'mp3',
          path: out,
          filename: `${stem}.mp3`,
          bytes,
          compacted: true,
        };
      }
      await fs.promises.rm(out, { force: true });
    }
    throw new Error('audio could not be compressed below the upload limit');
  }

  const { videoKbps: planned, audioKbps } = planVideoBitrate(
    duration,
    maxBytes,
  );
  const out = path.join(dir, `${stem}.compact.mp4`);
  for (const videoKbps of attemptsDown(planned, 20).filter(
    (rate) => rate >= 20,
  )) {
    const height = heightForBitrate(videoKbps);
    await fs.promises.rm(out, { force: true });
    await runFfmpeg(
      [
        '-y',
        '-i',
        file.path,
        '-vf',
        `scale=-2:min(ih\\,${height})`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        '-b:v',
        `${videoKbps}k`,
        '-maxrate',
        `${videoKbps}k`,
        '-bufsize',
        `${videoKbps * 2}k`,
        '-c:a',
        'aac',
        '-b:a',
        `${audioKbps}k`,
        '-movflags',
        '+faststart',
        out,
      ],
      signal,
    );
    const bytes = await sizeOf(out);
    if (bytes > 0 && bytes <= maxBytes) {
      return {
        kind: 'video',
        mime: 'video/mp4',
        ext: 'mp4',
        path: out,
        filename: `${stem}.mp4`,
        bytes,
        compacted: true,
      };
    }
    await fs.promises.rm(out, { force: true });
  }

  throw new Error('video could not be compressed below the upload limit');
}

export default compactToFit;
