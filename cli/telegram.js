/**
 * Terminal helpers for the Telegram handoff.
 * Best-effort clipboard and browser opening, with no extra dependencies.
 */

import { spawnSync } from 'node:child_process';

/**
 * Copy text to the system clipboard when a native clipboard tool exists.
 * Falls back to OSC 52 in a TTY.
 * @param {string} text
 * @returns {boolean}
 */
export function copyToClipboard(text) {
  const value = String(text || '');
  if (!value) return false;

  const candidates =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : process.platform === 'win32'
        ? [['clip', []]]
        : [
            ['wl-copy', []],
            ['xclip', ['-selection', 'clipboard']],
            ['xsel', ['--clipboard', '--input']],
          ];

  for (const [command, args] of candidates) {
    const result = spawnSync(command, args, {
      input: value,
      encoding: 'utf8',
      timeout: 1500,
    });
    if (result.status === 0) return true;
  }

  if (process.stdout.isTTY) {
    try {
      process.stdout.write(`\x1b]52;c;${Buffer.from(value).toString('base64')}\x07`);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Open a URL in the user's browser or Telegram client.
 * @param {string} url
 * @returns {boolean}
 */
export function openExternal(url) {
  const target = String(url || '');
  if (!target) return false;

  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [target]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', target]]
        : ['xdg-open', [target]];

  const result = spawnSync(command, args, { stdio: 'ignore', timeout: 5000 });
  return !result.error && result.status === 0;
}
