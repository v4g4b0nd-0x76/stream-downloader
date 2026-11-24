/**
 * Dependency-free alternate-screen toolkit for the Stream Save TUI.
 * Handles raw mode, key events, frame rendering, and box drawing.
 */

import readline from 'node:readline';

import { paint } from './tui.js';

const ENTER_ALT = '\x1b[?1049h';
const LEAVE_ALT = '\x1b[?1049l';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const CLEAR_FRAME = '\x1b[H\x1b[J';

const ANSI_RE = /\x1b\[[0-9;]*m/g;

/**
 * @param {string} text
 */
export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_RE, '');
}

/**
 * @param {string} text
 */
export function visibleLength(text) {
  return stripAnsi(text).length;
}

/**
 * Truncate to a visible width without ever cutting an escape sequence, and
 * close any colour left open so lines never bleed into each other.
 * @param {string} text
 * @param {number} width
 */
export function truncate(text, width) {
  const value = String(text ?? '');
  if (width <= 0) return '';
  if (visibleLength(value) <= width) return value;
  const limit = width > 1 ? width - 1 : width;
  let out = '';
  let visible = 0;
  let i = 0;
  let colored = false;
  while (i < value.length && visible < limit) {
    const ch = value[i];
    if (ch === '\x1b') {
      const end = value.indexOf('m', i);
      if (end === -1) break;
      const seq = value.slice(i, end + 1);
      out += seq;
      colored = seq !== '\x1b[0m';
      i = end + 1;
    } else {
      out += ch;
      visible += 1;
      i += 1;
    }
  }
  if (colored) out += '\x1b[0m';
  if (width > 1) out += '…';
  return out;
}

/**
 * Pad to a visible width (ANSI codes do not count as columns).
 * @param {string} text
 * @param {number} width
 */
export function pad(text, width) {
  const clipped = truncate(text, width);
  const gap = Math.max(0, width - visibleLength(clipped));
  return clipped + ' '.repeat(gap);
}

/**
 * Build the lines of a bordered box. Content lines are padded and clipped to
 * the inner width; the block is padded to `height` rows.
 *
 * @param {object} options
 * @param {string} [options.title]
 * @param {string[]} [options.lines]
 * @param {number} options.width
 * @param {number} [options.height]
 * @param {boolean} [options.focused]
 * @returns {string[]}
 */
export function boxLines({ title = '', lines = [], width, height, focused = false }) {
  const inner = Math.max(0, width - 2);
  const label = title ? ` ${truncate(title, Math.max(0, inner - 4))} ` : '';
  const dashes = Math.max(0, inner - 1 - label.length);
  const top = focused
    ? paint('amber', `╭─${label}${'─'.repeat(dashes)}╮`)
    : `╭─${label}${'─'.repeat(dashes)}╮`;
  const rows = [top];
  const visible = lines.slice(0, Math.max(0, height - 2));
  for (const line of visible) {
    rows.push(`│${pad(line, inner)}│`);
  }
  const filler = ' '.repeat(inner);
  while (rows.length < height - 1) {
    rows.push(focused ? paint('amber', `│${filler}│`) : `│${filler}│`);
  }
  rows.push(focused ? paint('amber', `╰${'─'.repeat(inner)}╯`) : `╰${'─'.repeat(inner)}╯`);
  return rows;
}

/**
 * Visible window of a scrollable list around the selection.
 * @param {number} total
 * @param {number} selected
 * @param {number} viewSize
 * @returns {{offset: number, count: number}}
 */
export function scrollWindow(total, selected, viewSize) {
  const size = Math.max(1, Math.min(viewSize, total));
  let offset = Math.max(0, Math.min(selected - Math.floor(size / 2), total - size));
  return { offset, count: size };
}

export class Screen {
  /**
   * @param {object} [options]
   * @param {NodeJS.ReadStream} [options.stdin]
   * @param {NodeJS.WriteStream} [options.stdout]
   */
  constructor({ stdin = process.stdin, stdout = process.stdout } = {}) {
    this.stdin = stdin;
    this.stdout = stdout;
    this.keyHandler = null;
    this.active = false;
  }

  get width() {
    return this.stdout.columns || 80;
  }

  get height() {
    return this.stdout.rows || 24;
  }

  enter() {
    if (this.active) return;
    this.stdout.write(ENTER_ALT + HIDE_CURSOR + CLEAR_FRAME);
    if (typeof this.stdin.setRawMode === 'function') {
      this.stdin.setRawMode(true);
    }
    this.stdin.resume();
    readline.emitKeypressEvents(this.stdin);
    this.onKeypress = (str, key) => this.keyHandler?.(str, key);
    this.stdin.on('keypress', this.onKeypress);
    this.onResize = () => this.keyHandler?.('', { name: '_resize' });
    this.stdout.on('resize', this.onResize);
    this.active = true;
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    this.stdin.removeListener('keypress', this.onKeypress);
    this.stdout.removeListener('resize', this.onResize);
    if (typeof this.stdin.setRawMode === 'function') {
      this.stdin.setRawMode(false);
    }
    this.stdin.pause();
    this.stdout.write(SHOW_CURSOR + LEAVE_ALT);
  }

  /**
   * @param {string} text
   */
  frame(text) {
    this.stdout.write(CLEAR_FRAME + text);
  }

  /**
   * @param {string} text
   */
  line(text = '') {
    this.stdout.write(`${text}\n`);
  }
}
