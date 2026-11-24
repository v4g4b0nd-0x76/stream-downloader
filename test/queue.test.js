import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  parseQueueEntries,
  prepareQueue,
  queueSlug,
  runQueue,
} from '../cli/queue.js';

describe('queue entries', () => {
  it('collects CLI URLs', () => {
    const entries = parseQueueEntries({ urls: ['https://a.example/1', 'https://a.example/2'] });
    assert.equal(entries.length, 2);
    assert.equal(entries[0].url, 'https://a.example/1');
    assert.equal(entries[0].outDir, '');
  });

  it('parses a queue file with optional columns and comments', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-queue-'));
    const file = path.join(dir, 'queue.txt');
    fs.writeFileSync(
      file,
      [
        '# nightly list',
        'https://youtube.com/watch?v=abc | ~/Downloads/Music | 22:30',
        'https://youtube.com/playlist?list=PL1 |',
        'https://cdn.example/movie.m3u8 | ~/Downloads/Films | +15m | 23:00',
        '',
      ].join('\n'),
    );
    const entries = parseQueueEntries({ queueFile: file });
    assert.equal(entries.length, 3);
    assert.equal(entries[0].outDir, '~/Downloads/Music');
    assert.equal(entries[0].start, '22:30');
    assert.equal(entries[1].outDir, '');
    assert.equal(entries[2].start, '+15m');
    assert.equal(entries[2].end, '23:00');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects unreadable files and empty queues', () => {
    assert.throws(
      () => parseQueueEntries({ queueFile: '/nonexistent/queue.txt' }),
      /Could not read queue file/,
    );
    assert.throws(() => parseQueueEntries({}), /No queue entries/);
  });

  it('builds deterministic slugs per source type', () => {
    assert.equal(queueSlug('https://www.youtube.com/watch?v=abc123', 0), '01-abc123');
    assert.equal(
      queueSlug('https://www.youtube.com/playlist?list=PL99', 2),
      '03-list-PL99',
    );
    assert.equal(queueSlug('https://youtu.be/xyz', 1), '02-xyz');
    assert.equal(
      queueSlug('https://open.spotify.com/playlist/37i9d', 3),
      '04-playlist-37i9d',
    );
    assert.match(
      queueSlug('https://cdn.example/a/b/movie.m3u8?token=1', 4),
      /^05-cdn-example-a-b-movie-m3u8$/,
    );
  });

  it('prepares directories and schedule times', () => {
    const now = new Date(2026, 10, 23, 21, 0, 0);
    const entries = parseQueueEntries({
      urls: ['https://youtube.com/watch?v=abc'],
    });
    const prepared = prepareQueue(entries, {
      baseDir: '~/Downloads',
      startAt: now.getTime() + 60_000,
      now,
    });
    assert.equal(prepared.length, 1);
    assert.match(prepared[0].outDir, /Downloads[\/\\]01-abc$/);
    assert.equal(prepared[0].start, now.getTime() + 60_000);
    assert.equal(prepared[0].end, 0);
  });
});

describe('queue scheduler', () => {
  const makeEntries = (n) =>
    Array.from({ length: n }, (_, index) => ({
      url: `https://example.com/${index}`,
      outDir: `/tmp/q/${index}`,
      start: 0,
      end: 0,
      index,
    }));

  const instantSleep = () => Promise.resolve();

  it('runs every entry and reports success', async () => {
    const ran = [];
    const summary = await runQueue(makeEntries(3), {
      jobs: 2,
      sleep: instantSleep,
      runJob: async (entry) => {
        ran.push(entry.index);
        return { path: `${entry.outDir}/file`, bytes: 10 };
      },
    });
    assert.deepEqual(ran.sort(), [0, 1, 2]);
    assert.equal(summary.tally.done, 3);
    assert.equal(summary.tally.failed, 0);
    assert.equal(summary.results[1].path, '/tmp/q/1/file');
  });

  it('respects the parallel job limit', async () => {
    let active = 0;
    let peak = 0;
    const summary = await runQueue(makeEntries(4), {
      jobs: 2,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      runJob: async (entry) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return { path: entry.outDir, bytes: 1 };
      },
    });
    assert.equal(summary.tally.done, 4);
    assert.equal(peak, 2);
  });

  it('marks failures without stopping other jobs', async () => {
    const summary = await runQueue(makeEntries(3), {
      jobs: 3,
      sleep: instantSleep,
      runJob: async (entry) => {
        if (entry.index === 1) throw new Error('boom');
        return { path: entry.outDir, bytes: 1 };
      },
    });
    assert.equal(summary.tally.done, 2);
    assert.equal(summary.tally.failed, 1);
    assert.equal(summary.results[1].status, 'failed');
    assert.equal(summary.results[1].error, 'boom');
  });

  it('delays entries until their start time', async () => {
    let clock = 1000;
    const started = [];
    const summary = await runQueue(
      makeEntries(2).map((entry, i) => ({ ...entry, start: i === 1 ? 5000 : 0 })),
      {
        jobs: 2,
        now: () => clock,
        sleep: async () => {
          clock += 1000;
        },
        runJob: async (entry) => {
          started.push({ index: entry.index, at: clock });
          return { path: entry.outDir, bytes: 1 };
        },
      },
    );
    assert.equal(summary.tally.done, 2);
    assert.equal(started.find((s) => s.index === 0).at, 1000);
    assert.equal(started.find((s) => s.index === 1).at, 5000);
  });

  it('cancels running jobs and skips pending when the window ends', async () => {
    let clock = 1000;
    const controllers = [];
    const summary = await runQueue(makeEntries(3), {
      jobs: 2,
      endAt: 3000,
      now: () => clock,
      sleep: async () => {
        clock += 1000;
      },
      runJob: async (entry, { signal }) => {
        controllers.push(signal);
        await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Download cancelled')));
          setTimeout(resolve, 10);
        });
        return { path: entry.outDir, bytes: 1 };
      },
    });
    assert.equal(summary.tally.cancelled, 2);
    assert.equal(summary.tally.skipped, 1);
    assert.equal(summary.results[2].status, 'skipped');
  });

  it('emits lifecycle events', async () => {
    const events = [];
    await runQueue(makeEntries(1), {
      jobs: 1,
      sleep: instantSleep,
      runJob: async () => ({ path: '/tmp/x', bytes: 1 }),
      onEvent: (event) => events.push(event.type),
    });
    assert.ok(events.includes('running'));
    assert.ok(events.includes('done'));
  });
});
