/**
 * Telegram bot configuration: bot token plus the single user allowed to use it.
 */

import os from 'node:os';
import path from 'node:path';

const FORMATS = new Set([
  'auto',
  'mp4',
  'm4a',
  'ts',
  'mp3',
  'webm',
  'mkv',
  'mov',
  'ogg',
  'flac',
]);

const HELP = `Usage: stream-save-bot [options]

  --token <token>          Telegram bot token (or TELEGRAM_BOT_TOKEN)
  --user <name|id>         Only this @username or numeric user id (or TELEGRAM_ALLOWED_USER)
  --quality <best|720p>    Default quality (or TELEGRAM_QUALITY)
  --format <mp4|mp3|...>   Default format (or TELEGRAM_FORMAT)
  --max-upload-mb <n>      Telegram upload cap (or TELEGRAM_MAX_UPLOAD_MB, default 50)
  --api-base <url>         Bot API origin (or TELEGRAM_API_BASE, default https://api.telegram.org)
  --no-compress            Disable compressing files to fit the upload cap
  --data-dir <dir>         Temp download directory (or STREAM_SAVE_DATA)
  --poll-timeout <sec>     Long-poll timeout (or TELEGRAM_POLL_TIMEOUT, default 25)
  -h, --help               Show this help
  -v, --version            Show the bot version
`;

/**
 * @param {string} value
 * @returns {{ allowedUsername: string, allowedUserId: string }}
 */
export function normalizeAllowedUser(value) {
  const raw = String(value || '')
    .trim()
    .replace(/^@/, '');
  if (!raw) return { allowedUsername: '', allowedUserId: '' };
  if (/^-?\d+$/.test(raw)) {
    return { allowedUsername: '', allowedUserId: raw };
  }
  if (!/^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(raw)) {
    throw new Error(
      'Allowed user must be a @username or a numeric Telegram user id',
    );
  }
  return { allowedUsername: raw, allowedUserId: '' };
}

/**
 * @param {number} value
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampNumber(value, name, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return Math.round(value);
}

/**
 * @param {string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parseBotConfig(argv = [], env = process.env) {
  const config = {
    token: String(env.TELEGRAM_BOT_TOKEN || '').trim(),
    allowedUsername: '',
    allowedUserId: '',
    quality: String(env.TELEGRAM_QUALITY || 'best').toLowerCase(),
    format: String(env.TELEGRAM_FORMAT || 'mp4').toLowerCase(),
    maxUploadMb: Number(env.TELEGRAM_MAX_UPLOAD_MB || 50),
    apiBase: String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').trim(),
    compress: String(env.TELEGRAM_COMPRESS || '1') !== '0',
    dataDir:
      env.STREAM_SAVE_DATA || path.join(os.tmpdir(), 'stream-save-bot'),
    pollTimeout: Number(env.TELEGRAM_POLL_TIMEOUT || 25),
    help: false,
    version: false,
  };

  const allowed = normalizeAllowedUser(env.TELEGRAM_ALLOWED_USER || '');
  config.allowedUsername = allowed.allowedUsername;
  config.allowedUserId = allowed.allowedUserId;

  const next = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`);
    return argv[i + 1];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    switch (flag) {
      case '-h':
      case '--help':
        config.help = true;
        break;
      case '-v':
      case '--version':
        config.version = true;
        break;
      case '--token':
        config.token = String(next(i, flag)).trim();
        i += 1;
        break;
      case '--user': {
        const parsed = normalizeAllowedUser(next(i, flag));
        config.allowedUsername = parsed.allowedUsername;
        config.allowedUserId = parsed.allowedUserId;
        i += 1;
        break;
      }
      case '--quality':
        config.quality = String(next(i, flag)).toLowerCase();
        i += 1;
        break;
      case '--format':
        config.format = String(next(i, flag)).toLowerCase();
        i += 1;
        break;
      case '--max-upload-mb':
        config.maxUploadMb = Number(next(i, flag));
        i += 1;
        break;
      case '--api-base':
        config.apiBase = String(next(i, flag)).trim();
        i += 1;
        break;
      case '--compress':
        config.compress = true;
        break;
      case '--no-compress':
        config.compress = false;
        break;
      case '--data-dir':
        config.dataDir = next(i, flag);
        i += 1;
        break;
      case '--poll-timeout':
        config.pollTimeout = Number(next(i, flag));
        i += 1;
        break;
      default:
        throw new Error(`Unknown option: ${flag}`);
    }
  }

  config.dataDir = path.resolve(config.dataDir);
  config.maxUploadMb = clampNumber(
    config.maxUploadMb,
    'Max upload size',
    1,
    2000,
  );
  config.pollTimeout = clampNumber(
    config.pollTimeout,
    'Poll timeout',
    1,
    60,
  );

  if (!/^(best|auto|\d{3,4}p)$/i.test(config.quality)) {
    throw new Error(
      `Invalid quality "${config.quality}" (use best, auto, or 480p/720p/1080p)`,
    );
  }
  if (!FORMATS.has(config.format)) {
    throw new Error(
      `Invalid format "${config.format}" (use ${[...FORMATS].join(', ')})`,
    );
  }

  if (!config.help && !config.version) {
    if (!config.token) {
      throw new Error(
        'A Telegram bot token is required (--token or TELEGRAM_BOT_TOKEN)',
      );
    }
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(config.token)) {
      throw new Error(
        'The bot token does not look valid (expected "<id>:<secret>")',
      );
    }
    if (!config.allowedUsername && !config.allowedUserId) {
      throw new Error(
        'An allowed user is required (--user @name or TELEGRAM_ALLOWED_USER)',
      );
    }
  }

  if (!/^https?:\/\/[^/\s]+/i.test(config.apiBase)) {
    throw new Error(
      `Invalid Bot API base "${config.apiBase}" (use https://api.telegram.org or a local Bot API URL)`,
    );
  }
  config.apiBase = config.apiBase.replace(/\/+$/, '');

  return config;
}

export { HELP as BOT_HELP, FORMATS as BOT_FORMATS };
export default parseBotConfig;
