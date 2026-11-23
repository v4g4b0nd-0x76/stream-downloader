export const DEFAULT_TELEGRAM_BOT = 'MegaSaverBot';

/**
 * Build a Telegram deep link that opens a bot with the page URL prefilled.
 * Telegram shows the draft but never sends it automatically.
 * @param {string} pageUrl
 * @param {string} botUsername
 * @returns {string}
 */
export function telegramDeepLink(pageUrl, botUsername = DEFAULT_TELEGRAM_BOT) {
  const target = String(pageUrl || '').trim();
  if (!/^https?:\/\//i.test(target)) return '';
  const bot = String(botUsername || DEFAULT_TELEGRAM_BOT)
    .trim()
    .replace(/^@/, '')
    .replace(/[^A-Za-z0-9_]/g, '');
  if (!bot) return '';
  return `https://t.me/${bot}?text=${encodeURIComponent(target)}`;
}

/**
 * @param {{ kind?: string, pageUrl?: string, url?: string }} stream
 * @returns {boolean}
 */
export function canShareToTelegram(stream) {
  if (!stream || stream.kind === 'spotify') return false;
  const target = String(stream.pageUrl || '').trim();
  return /^https?:\/\//i.test(target);
}

/**
 * Whether an engine source is a page URL the Telegram bot can handle.
 * Direct HLS/media links and Spotify are excluded.
 * @param {{ kind?: string } | null | undefined} source
 * @returns {boolean}
 */
export function canHandoffSource(source) {
  return !!source && (source.kind === 'youtube' || source.kind === 'youtube-playlist');
}
