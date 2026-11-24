/**
 * Time expression parsing for queue scheduling.
 *
 * Accepted forms (all local time):
 *   HH:MM            22:30 (rolls to tomorrow when already past)
 *   HH:MM:SS         22:30:05
 *   YYYY-MM-DD HH:MM 2026-11-24 22:30
 *   YYYY-MM-DDTHH:MM[:SS]
 *   +90s / +15m / +2h / +1d   relative to now ("+" optional)
 */

const RELATIVE_UNITS = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * @param {string} value
 * @param {Date} [now]
 * @returns {number} epoch milliseconds
 */
export function parseWhen(value, now = new Date()) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('Empty time value');

  const relative = raw.match(/^\+?(\d+(?:\.\d+)?)\s*([smhd])$/i);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = RELATIVE_UNITS[relative[2].toLowerCase()];
    return now.getTime() + amount * unit;
  }

  const datePart = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/,
  );
  if (datePart) {
    const [, year, month, day, hour, minute, second] = datePart;
    const parsed = new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second || 0),
      0,
    );
    const matches =
      !Number.isNaN(parsed.getTime()) &&
      parsed.getFullYear() === Number(year) &&
      parsed.getMonth() === Number(month) - 1 &&
      parsed.getDate() === Number(day) &&
      parsed.getHours() === Number(hour) &&
      parsed.getMinutes() === Number(minute) &&
      parsed.getSeconds() === Number(second || 0);
    if (!matches) {
      throw new Error(`Invalid date/time: "${raw}"`);
    }
    return parsed.getTime();
  }

  const clock = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (clock) {
    const hour = Number(clock[1]);
    const minute = Number(clock[2]);
    const second = Number(clock[3] || 0);
    if (hour > 23 || minute > 59 || second > 59) {
      throw new Error(`Invalid time of day: "${raw}"`);
    }
    const parsed = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hour,
      minute,
      second,
      0,
    );
    if (parsed.getTime() <= now.getTime()) {
      parsed.setDate(parsed.getDate() + 1);
    }
    return parsed.getTime();
  }

  throw new Error(
    `Could not parse time "${raw}". Use HH:MM, YYYY-MM-DD HH:MM, or +15m style offsets.`,
  );
}

/**
 * Human readable remaining time, e.g. "1h 12m" or "45s".
 * @param {number} targetMs
 * @param {number} [fromMs]
 */
export function formatUntil(targetMs, fromMs = Date.now()) {
  let seconds = Math.max(0, Math.round((targetMs - fromMs) / 1000));
  const days = Math.floor(seconds / 86400);
  seconds -= days * 86400;
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;

  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds && !days && !hours) parts.push(`${seconds}s`);
  return parts.join(' ') || 'now';
}

/**
 * Local "YYYY-MM-DD HH:MM" stamp for tables.
 * @param {number} ms
 */
export function formatStamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}
