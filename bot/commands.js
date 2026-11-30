/**
 * Telegram command parsing and authorization helpers.
 */

import { formatBytes, formatSpeed } from '../engine/format.js';
import { BOT_FORMATS } from './config.js';

const QUALITY_RE = /^(best|auto|\d{3,4}p)$/i;
const URL_RE = /https?:\/\/[^\s<>"']+/gi;

export const BOT_COMMANDS = Object.freeze([
  'start',
  'help',
  'quality',
  'format',
  'search',
  'cancel',
  'version',
  'id',
]);

/** Menu shown by Telegram's "/" button. */
export const BOT_COMMAND_MENU = Object.freeze([
  { command: 'quality', description: 'Show or set download quality' },
  { command: 'format', description: 'Show or set output format' },
  { command: 'search', description: 'Search YouTube, SoundCloud, and more' },
  { command: 'cancel', description: 'Cancel a queued or running download' },
  { command: 'version', description: 'Bot and tool versions' },
  { command: 'id', description: 'Show your Telegram user id' },
  { command: 'help', description: 'How to use this bot' },
  { command: 'start', description: 'Welcome message' },
]);

/**
 * @param {string} [text]
 * @returns {{ name: string, arg: string } | null}
 */
export function parseCommand(text) {
  const value = String(text || '').trim();
  if (!value.startsWith('/')) return null;
  const token = value.split(/\s+/, 1)[0];
  const name = token.slice(1).split('@', 1)[0].toLowerCase();
  if (!name) return null;
  const arg = value.slice(token.length).trim();
  return { name, arg };
}

/**
 * @param {{ id?: number|string, username?: string } | null | undefined} user
 * @param {{ allowedUsername?: string, allowedUserId?: string }} config
 * @returns {boolean}
 */
export function isAllowedUser(user, config = {}) {
  if (!user) return false;
  if (
    config.allowedUserId &&
    String(user.id) === String(config.allowedUserId)
  ) {
    return true;
  }
  if (config.allowedUsername) {
    return (
      String(user.username || '').toLowerCase() ===
      String(config.allowedUsername).toLowerCase()
    );
  }
  return false;
}

/**
 * Extract http(s) links from a message, ignoring trailing punctuation.
 *
 * @param {string} [text]
 * @returns {string[]}
 */
export function extractUrls(text) {
  const found = String(text || '').match(URL_RE) || [];
  const urls = [];
  const seen = new Set();
  for (const raw of found) {
    const candidate = raw.replace(/[),.;!?'"]+$/g, '');
    if (seen.has(candidate)) continue;
    try {
      const parsed = new URL(candidate);
      if (!/^https?:$/.test(parsed.protocol)) continue;
      seen.add(candidate);
      urls.push(candidate);
    } catch {
      // skip malformed link
    }
  }
  return urls;
}

/**
 * @param {string} [value]
 * @returns {boolean}
 */
export function isValidQuality(value) {
  return QUALITY_RE.test(String(value || '').trim());
}

/**
 * @param {string} [value]
 * @returns {boolean}
 */
export function isValidFormat(value) {
  return BOT_FORMATS.has(String(value || '').trim().toLowerCase());
}

/**
 * @param {{ quality?: string, format?: string }} state
 * @param {string} value
 * @returns {string} normalized quality
 */
export function setStateQuality(state, value) {
  const quality = String(value || '').trim().toLowerCase();
  if (!isValidQuality(quality)) {
    throw new Error('Use /quality best, auto, or a height like 480p, 720p, 1080p');
  }
  state.quality = quality;
  return quality;
}

/**
 * @param {{ quality?: string, format?: string }} state
 * @param {string} value
 * @returns {string} normalized format
 */
export function setStateFormat(state, value) {
  const format = String(value || '').trim().toLowerCase();
  if (!isValidFormat(format)) {
    throw new Error(`Use /format ${[...BOT_FORMATS].join(', ')}`);
  }
  state.format = format;
  return format;
}

/**
 * @param {{ percent?: number, loaded?: number, total?: number, speedBps?: number, phase?: string }} progress
 * @returns {string}
 */
export function formatProgress(progress = {}) {
  const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
  const loaded = Number(progress.loaded) || 0;
  const total = Number(progress.total) || 0;
  const speed = Number(progress.speedBps) || 0;
  const parts = [`${percent.toFixed(0)}%`];
  if (total > 0) parts.push(`${formatBytes(loaded)}/${formatBytes(total)}`);
  else if (loaded > 0) parts.push(formatBytes(loaded));
  if (speed > 0) parts.push(formatSpeed(speed));
  if (progress.phase && progress.phase !== 'download') {
    parts.push(String(progress.phase));
  }
  return `⏳ Downloading · ${parts.join(' · ')}`;
}

/**
 * @param {{ quality?: string, format?: string }} [state]
 * @returns {string}
 */
export function helpText(state = {}) {
  const quality = state.quality || 'best';
  const format = state.format || 'mp4';
  return [
    'Stream Save bot',
    '',
    'Send a link and I will suggest its qualities and formats; pick one to download.',
    'Send a title to search, or use /search. YouTube, SoundCloud, Vimeo,',
    'TikTok, Instagram, most video sites, HLS/MP4/WebM, and Spotify work.',
    '',
    'Commands',
    '/search <query> — search YouTube, SoundCloud, and site search pages',
    '/quality [best|auto|480p|720p|1080p] — show or set quality',
    '/format [mp4|mp3|m4a|ts|webm] — show or set format',
    '/cancel — choose a queued or running download to cancel',
    '/version — bot, yt-dlp, ffmpeg, and spotDL versions',
    '/id — show your Telegram user id',
    '/help — this message',
    '',
    `Current: quality ${quality} · format ${format}`,
  ].join('\n');
}

/**
 * @param {{ quality?: string, format?: string }} [state]
 * @returns {string}
 */
export function startText(state = {}) {
  return [
    '👋 Welcome to Stream Save.',
    '',
    helpText(state),
  ].join('\n');
}

export default {
  BOT_COMMANDS,
  BOT_COMMAND_MENU,
  parseCommand,
  isAllowedUser,
  extractUrls,
  isValidQuality,
  isValidFormat,
  setStateQuality,
  setStateFormat,
  formatProgress,
  helpText,
  startText,
};
