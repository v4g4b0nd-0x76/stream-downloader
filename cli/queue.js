/**
 * Queue scheduling for the Stream Save CLI.
 *
 * A queue is a list of entries (CLI URLs and/or a queue file). Entries run as
 * parallel jobs, each into its own directory, honouring per-entry or global
 * start/end times. The scheduler itself is dependency-injected (now/sleep/
 * runJob) so tests can drive it with fake clocks and fake jobs.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { paint } from './tui.js';
import { parseWhen, formatStamp, formatUntil } from './schedule.js';

/**
 * @param {string} value
 */
function expandHome(value) {
  const raw = String(value || '');
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

/**
 * Deterministic, filesystem-safe directory name for an entry.
 * @param {string} url
 * @param {number} index
 */
export function queueSlug(url, index) {
  let slug = '';
  try {
    const parsed = new URL(String(url));
    const host = parsed.hostname.replace(/^www\./, '').replace(/^open\./, '');
    if (host === 'youtu.be') {
      slug = parsed.pathname.split('/').filter(Boolean)[0] || '';
    } else if (host === 'youtube.com' || host === 'm.youtube.com') {
      const v = parsed.searchParams.get('v');
      const list = parsed.searchParams.get('list');
      slug = v || (list ? `list-${list}` : '');
    } else if (host === 'spotify.com') {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) slug = `${parts[0]}-${parts[1]}`;
    }
    if (!slug) {
      slug = `${host}${parsed.pathname}`
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60);
    }
  } catch {
    slug = '';
  }
  const prefix = String(index + 1).padStart(2, '0');
  return `${prefix}-${slug || 'item'}`;
}

/**
 * Build queue entries from CLI URLs and an optional queue file.
 *
 * Queue file lines: `URL [| outDir [| start [| end]]]`. Blank lines and `#`
 * comments are ignored; `~` in paths is expanded.
 *
 * @param {object} options
 * @param {string[]} [options.urls]
 * @param {string} [options.queueFile]
 */
export function parseQueueEntries({ urls = [], queueFile = '' } = {}) {
  const entries = [];
  for (const raw of urls) {
    const url = String(raw || '').trim();
    if (!url) continue;
    entries.push({ url, outDir: '', start: '', end: '' });
  }

  if (queueFile) {
    const file = expandHome(queueFile);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      throw new Error(`Could not read queue file ${file}: ${err.message}`);
    }
    text.split(/\r?\n/).forEach((line, i) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const parts = trimmed.split('|').map((part) => part.trim());
      if (!parts[0]) {
        throw new Error(`Queue file line ${i + 1}: missing URL`);
      }
      entries.push({
        url: parts[0],
        outDir: parts[1] || '',
        start: parts[2] || '',
        end: parts[3] || '',
      });
    });
  }

  if (!entries.length) {
    throw new Error('No queue entries were provided');
  }
  return entries;
}

/**
 * Resolve per-entry output directories and schedule times.
 *
 * @param {Array<{url: string, outDir?: string, start?: string, end?: string}>} entries
 * @param {object} options
 * @param {string} options.baseDir
 * @param {number} [options.startAt]
 * @param {number} [options.endAt]
 * @param {Date} [options.now]
 */
export function prepareQueue(entries, { baseDir, startAt = 0, endAt = 0, now = new Date() } = {}) {
  const base = path.resolve(expandHome(baseDir));
  return entries.map((entry, index) => {
    const outDir = entry.outDir
      ? path.resolve(expandHome(entry.outDir))
      : path.join(base, queueSlug(entry.url, index));
    return {
      url: entry.url,
      outDir,
      start: entry.start ? parseWhen(entry.start, now) : startAt || 0,
      end: entry.end ? parseWhen(entry.end, now) : endAt || 0,
      index,
    };
  });
}

/**
 * Run a prepared queue.
 *
 * @param {Array<{url: string, outDir: string, start: number, end: number, index: number}>} entries
 * @param {object} options
 * @param {number} [options.jobs] maximum parallel downloads
 * @param {number} [options.endAt] global window end (epoch ms); 0 disables
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {(entry: object, ctx: object) => Promise<object>} options.runJob
 * @param {(event: object) => void} [options.onEvent]
 * @param {AbortSignal} [options.signal]
 */
export async function runQueue(entries, options = {}) {
  const {
    jobs = 2,
    endAt = 0,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    runJob,
    onEvent = () => {},
    signal,
  } = options;

  const results = entries.map((entry) => ({
    index: entry.index,
    url: entry.url,
    outDir: entry.outDir,
    status: 'pending',
  }));

  const pending = [...entries].sort(
    (a, b) => a.start - b.start || a.index - b.index,
  );
  const active = new Set();
  let interrupted = false;

  const settle = (entry, patch, event) => {
    results[entry.index] = { ...results[entry.index], ...patch };
    onEvent({ type: patch.status, index: entry.index, entry, ...event });
  };

  const launch = (entry) => {
    const controller = new AbortController();
    const job = { entry, controller, windowEnded: false };
    active.add(job);
    onEvent({ type: 'running', index: entry.index, entry });
    runJob(entry, {
      index: entry.index,
      signal: controller.signal,
      onProgress: (progress) =>
        onEvent({ type: 'progress', index: entry.index, progress }),
    })
      .then((result) => {
        active.delete(job);
        settle(entry, {
          status: 'done',
          path: result?.path || entry.outDir,
          bytes: Number(result?.bytes) || 0,
          filename: result?.filename || '',
          count: Number(result?.count) || 1,
        });
      })
      .catch((err) => {
        active.delete(job);
        const message = err?.message || String(err);
        const cancelled =
          job.windowEnded ||
          interrupted ||
          err?.name === 'AbortError' ||
          /cancelled|aborted/i.test(message);
        settle(
          entry,
          {
            status: cancelled ? 'cancelled' : 'failed',
            error: cancelled
              ? job.windowEnded
                ? 'download window ended'
                : 'interrupted'
              : message,
          },
          cancelled ? {} : { error: message },
        );
      });
  };

  while (pending.length || active.size) {
    const t = now();
    const windowOver = Boolean(endAt) && t >= endAt;

    if (signal?.aborted && !interrupted) {
      interrupted = true;
    }

    if (windowOver || interrupted) {
      for (const job of active) {
        job.windowEnded = windowOver;
        job.controller.abort();
      }
      for (const entry of pending) {
        settle(entry, {
          status: 'skipped',
          error: windowOver ? 'download window ended' : 'interrupted',
        });
      }
      pending.length = 0;
    } else {
      while (
        pending.length &&
        active.size < jobs &&
        pending[0].start <= t &&
        (!endAt || pending[0].start < endAt)
      ) {
        launch(pending.shift());
      }
      for (const entry of pending) {
        onEvent({
          type: 'waiting',
          index: entry.index,
          entry,
          start: entry.start,
          nowMs: t,
        });
      }
    }

    if (!pending.length && !active.size) break;
    await sleep(250);
  }

  const tally = { done: 0, failed: 0, skipped: 0, cancelled: 0 };
  for (const result of results) tally[result.status] += 1;
  return { results, tally };
}

/**
 * Live queue rendering: transitions as plain lines when not a TTY, a
 * continuously repainted block of active rows when it is.
 */
export class QueueView {
  /**
   * @param {object} options
   * @param {boolean} [options.interactive]
   * @param {number} [options.maxRows]
   */
  constructor({ interactive = false, maxRows = 12 } = {}) {
    this.interactive = interactive;
    this.maxRows = maxRows;
    this.rows = new Map();
    this.drawn = 0;
    this.labels = new Map();
  }

  /**
   * @param {number} index
   * @param {string} url
   * @param {string} outDir
   */
  label(index, url, outDir) {
    this.labels.set(index, { url, outDir });
  }

  /**
   * @param {object} event
   */
  update(event) {
    const { type, index } = event;
    if (type === 'waiting') {
      this.rows.set(index, {
        state: 'waiting',
        text: `waiting until ${formatStamp(event.start)} (in ${formatUntil(
          event.start,
          event.nowMs,
        )})`,
      });
      this.repaint();
      return;
    }
    if (type === 'running') {
      this.rows.set(index, { state: 'running', text: 'starting…' });
      this.repaint();
      return;
    }
    if (type === 'progress') {
      const row = this.rows.get(index);
      if (!row) return;
      row.text = describeProgress(event.progress);
      this.repaint();
      return;
    }

    const label = this.labels.get(index) || { url: '' };
    const slug = path.basename(label.outDir || `#${index + 1}`);
    let line = '';
    if (type === 'done') {
      const count = Number(event.count) || 1;
      line = `✔ ${slug} · saved${count > 1 ? ` ${count} files` : ''}${
        label.outDir ? ` → ${label.outDir}` : ''
      }`;
    } else if (type === 'failed') {
      line = `✖ ${slug} · ${event.error || 'failed'}`;
    } else if (type === 'skipped') {
      line = `– ${slug} · skipped (${event.error || 'window ended'})`;
    } else if (type === 'cancelled') {
      line = `✖ ${slug} · cancelled`;
    }
    if (!line) return;

    this.rows.delete(index);
    if (this.interactive) {
      this.clearRows();
    }
    process.stderr.write(`${paint(type === 'done' ? 'green' : type === 'failed' ? 'red' : 'dim', line)}\n`);
    this.repaint();
  }

  clearRows() {
    if (this.drawn > 0) {
      process.stderr.write(`\x1b[${this.drawn}A\x1b[J`);
      this.drawn = 0;
    }
  }

  repaint() {
    if (!this.interactive) return;
    this.clearRows();
    const visible = [...this.rows.entries()].slice(0, this.maxRows);
    for (const [, row] of visible) {
      const mark = row.state === 'running' ? '▸' : '·';
      process.stderr.write(
        `  ${paint(row.state === 'running' ? 'amber' : 'dim', `${mark} ${row.text}`)}\n`,
      );
      this.drawn += 1;
    }
    const hidden = this.rows.size - visible.length;
    if (hidden > 0) {
      process.stderr.write(`  ${paint('dim', `· ${hidden} more queued`)}\n`);
      this.drawn += 1;
    }
  }

  close() {
    this.clearRows();
  }
}

/**
 * @param {object} progress
 */
function describeProgress(progress) {
  if (!progress) return 'downloading…';
  const percent = Number(progress.percent);
  const speed = Number(progress.speedBps);
  const bits = [];
  if (Number.isFinite(percent) && percent > 0) {
    bits.push(`${Math.min(100, Math.round(percent))}%`);
  }
  if (Number(progress.loaded) > 0 && Number(progress.total) > 0) {
    bits.push(`${progress.loaded}/${progress.total} bytes`);
  } else if (Number(progress.loaded) > 0) {
    bits.push(`${progress.loaded} bytes`);
  }
  if (Number.isFinite(speed) && speed > 0) {
    bits.push(`${(speed / 1024).toFixed(0)} KB/s`);
  }
  if (progress.message && !bits.length) return progress.message;
  return bits.length ? `downloading · ${bits.join(' · ')}` : 'downloading…';
}

/**
 * Print the final queue summary (shared by the flag-driven queue and the TUI).
 * @param {{results: Array, tally: Record<string, number>}} summary
 * @param {boolean} json
 */
export function printQueueSummary(summary, json) {
  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: summary.tally.failed === 0,
          tally: summary.tally,
          results: summary.results,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  process.stderr.write(`\n${paint('amber', '■')} Queue summary\n`);
  for (const result of summary.results) {
    const slug = path.basename(result.outDir || `#${result.index + 1}`);
    if (result.status === 'done') {
      const count = Number(result.count) || 1;
      process.stderr.write(
        `  ${paint('green', '✔')} ${slug} · saved${
          count > 1 ? ` ${count} files` : ''
        } → ${result.path || result.outDir}\n`,
      );
    } else if (result.status === 'failed') {
      process.stderr.write(
        `  ${paint('red', '✖')} ${slug} · ${result.error || 'failed'}\n`,
      );
    } else if (result.status === 'skipped') {
      process.stderr.write(
        `  ${paint('dim', '–')} ${slug} · skipped (${result.error || 'window ended'})\n`,
      );
    } else if (result.status === 'cancelled') {
      process.stderr.write(
        `  ${paint('dim', '✖')} ${slug} · cancelled\n`,
      );
    }
  }
  const { done, failed, skipped, cancelled } = summary.tally;
  const parts = [`${done} done`];
  if (failed) parts.push(`${failed} failed`);
  if (skipped) parts.push(`${skipped} skipped`);
  if (cancelled) parts.push(`${cancelled} cancelled`);
  process.stderr.write(`  ${paint('dim', parts.join(' · '))}\n`);
}

/**
 * Print the schedule table before the queue starts.
 * @param {Array<{index: number, url: string, outDir: string, start: number, end: number}>} entries
 * @param {object} options
 * @param {number} options.nowMs
 * @param {number} [options.jobs]
 */
export function printSchedule(entries, { nowMs, jobs = 2 } = {}) {
  process.stderr.write(
    `\n${paint('amber', '■')} Queue · ${entries.length} item${
      entries.length === 1 ? '' : 's'
    } · ${jobs} in parallel\n`,
  );
  for (const entry of entries) {
    const slug = path.basename(entry.outDir);
    const start = entry.start
      ? `${formatStamp(entry.start)} (in ${formatUntil(entry.start, nowMs)})`
      : 'now';
    const end = entry.end ? `ends ${formatStamp(entry.end)}` : '';
    process.stderr.write(
      `  ${paint('dim', String(entry.index + 1).padStart(2, '0'))}  ${start.padEnd(30)} ${paint('dim', slug)}\n`,
    );
    process.stderr.write(`      ${paint('dim', entry.url)}\n`);
    if (end) process.stderr.write(`      ${paint('dim', end)}\n`);
  }
  process.stderr.write('');
}
