import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  chooseDefaults,
  choiceLabel,
  describeItem,
  summarizeItems,
} from '../cli/app.js';
import { boxLines, pad, scrollWindow, truncate, stripAnsi } from '../cli/screen.js';

const YOUTUBE = {
  kind: 'youtube',
  formats: ['mp4', 'mp3'],
  qualities: [
    { id: 'best', label: 'Best available' },
    { id: '1080p', label: '1080p' },
  ],
};

const SPOTIFY = {
  kind: 'spotify',
  formats: ['mp3', 'm4a', 'flac'],
  bitrates: [
    { id: '128k', requiresCookies: false },
    { id: '256k', requiresCookies: true },
  ],
};

const HLS = {
  kind: 'hls',
  type: 'master',
  formats: ['ts', 'mp4'],
  qualities: [{ id: 'v1', label: '720p' }],
};

describe('TUI chooseDefaults', () => {
  it('defaults YouTube to best mp4', () => {
    assert.deepEqual(chooseDefaults(YOUTUBE, {}), {
      format: 'mp4',
      qualityId: 'best',
      bitrate: '',
    });
  });

  it('drops quality for mp3 audio', () => {
    assert.deepEqual(chooseDefaults(YOUTUBE, { format: 'mp3' }), {
      format: 'mp3',
      qualityId: '',
      bitrate: '',
    });
  });

  it('picks the first usable Spotify bitrate without cookies', () => {
    assert.deepEqual(chooseDefaults(SPOTIFY, {}), {
      format: 'mp3',
      qualityId: '',
      bitrate: '128k',
    });
  });

  it('uses the requested Spotify bitrate when cookies allow it', () => {
    assert.deepEqual(chooseDefaults(SPOTIFY, { bitrate: '256k', cookies: 'c.txt' }), {
      format: 'mp3',
      qualityId: '',
      bitrate: '256k',
    });
  });

  it('defaults direct sources to their first format/quality', () => {
    assert.deepEqual(chooseDefaults(HLS, {}), {
      format: 'ts',
      qualityId: 'v1',
      bitrate: '',
    });
  });
});

describe('TUI item rows', () => {
  it('shows slug, choice, and status', () => {
    const row = describeItem({
      id: 0,
      status: 'ready',
      armed: false,
      outDir: '/tmp/Downloads/01-abc123',
      choice: { format: 'mp4', qualityId: '1080p', bitrate: '' },
      source: YOUTUBE,
    });
    assert.match(row, /01-abc123/);
    assert.match(row, /MP4 \(video\)·1080p/);
    assert.match(row, /ready/);
  });

  it('shows live progress while downloading', () => {
    const row = describeItem({
      id: 1,
      status: 'downloading',
      outDir: '/tmp/02-x',
      choice: { format: 'mp4', qualityId: 'best', bitrate: '' },
      source: YOUTUBE,
      progress: { percent: 45.4, speedBps: 1024 * 300 },
    });
    assert.match(row, /45%/);
  });

  it('shows countdown for scheduled items', () => {
    const start = Date.now() + 15 * 60 * 1000;
    const row = describeItem({
      id: 2,
      status: 'waiting',
      armed: true,
      start,
      outDir: '/tmp/03-y',
      choice: { format: 'mp3', qualityId: '', bitrate: '128k' },
      source: SPOTIFY,
    });
    assert.match(row, /at \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    assert.match(row, /in \d+m/);
  });

  it('labels chapter children', () => {
    const row = describeItem({
      id: 3,
      status: 'ready',
      armed: false,
      outDir: '/tmp/04-z',
      choice: { format: 'mp4', qualityId: 'best', bitrate: '' },
      source: YOUTUBE,
      chapter: { title: 'Intro', start: 0, end: 30, index: 0 },
    });
    assert.match(row, /⧗ Intro/);
  });
});

describe('TUI summaries', () => {
  it('maps terminal statuses and marks unfinished as skipped', () => {
    const summary = summarizeItems([
      { id: 0, url: 'u', outDir: '/a', status: 'done', result: { path: '/a/f', count: 1 } },
      { id: 1, url: 'u', outDir: '/b', status: 'failed', error: 'boom' },
      { id: 2, url: 'u', outDir: '/c', status: 'ready' },
      { id: 3, url: 'u', outDir: '/d', status: 'cancelled', error: 'cancelled' },
    ]);
    assert.deepEqual(summary.tally, { done: 1, failed: 1, skipped: 1, cancelled: 1 });
    assert.equal(summary.results[2].status, 'skipped');
    assert.equal(summary.results[2].error, 'not started');
  });
});

describe('screen toolkit', () => {
  it('truncates with an ellipsis', () => {
    assert.equal(truncate('abcdef', 4), 'abc…');
    assert.equal(truncate('ab', 4), 'ab');
  });

  it('pads to the exact width', () => {
    assert.equal(pad('ab', 5), 'ab   ');
    assert.equal(pad('abcdef', 3), 'ab…');
  });

  it('draws boxes with exact line widths', () => {
    const rows = boxLines({
      title: 'queue',
      lines: ['one', 'two'],
      width: 20,
      height: 5,
    });
    assert.equal(rows.length, 5);
    for (const row of rows) {
      assert.equal(row.length, 20);
    }
    assert.match(rows[0], /╭.*queue/);
    assert.match(rows[4], /╰/);
  });

  it('scrolls lists around the selection', () => {
    assert.deepEqual(scrollWindow(3, 0, 10), { offset: 0, count: 3 });
    assert.deepEqual(scrollWindow(50, 0, 10), { offset: 0, count: 10 });
    assert.deepEqual(scrollWindow(50, 45, 10), { offset: 40, count: 10 });
    assert.deepEqual(scrollWindow(50, 25, 10).offset, 20);
  });

  it('truncates ANSI strings without cutting escape sequences', () => {
    const out = truncate('\x1b[38;5;214mabcdefgh\x1b[0m tail', 5);
    assert.equal(stripAnsi(out), 'abcd…');
    assert.ok(out.includes('\x1b[0m…'), 'closes the colour before the ellipsis');
    assert.match(out, /^\x1b\[38;5;214m/);
  });

  it('leaves short ANSI strings untouched', () => {
    const value = '\x1b[32mab\x1b[0m';
    assert.equal(truncate(value, 10), value);
  });

  it('pads ANSI strings to their visible width', () => {
    const out = pad('\x1b[32mab\x1b[0m', 5);
    assert.equal(stripAnsi(out), 'ab   ');
    assert.equal(out.length, 5 + '\x1b[32m'.length + '\x1b[0m'.length);
  });

  it('keeps box borders aligned with coloured rows', () => {
    const rows = boxLines({
      title: 'queue',
      lines: ['\x1b[32m✔ saved\x1b[0m', 'plain'],
      width: 16,
      height: 4,
    });
    for (const row of rows) {
      assert.equal(stripAnsi(row).length, 16);
    }
  });
});
