import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createProgressTracker,
  formatSpeed,
  formatMediaTime,
  formatTimeProgress,
} from '../download/progress.js';

describe('progress speed', () => {
  it('reports non-zero speed after observing bytes', async () => {
    /** @type {object[]} */
    const updates = [];
    const progress = createProgressTracker((u) => updates.push(u));
    progress.setPhase('download', 'Downloading…');
    progress.setTotal(10);

    progress.observeBytes(200_000);
    await new Promise((r) => setTimeout(r, 60));
    progress.observeBytes(300_000);
    progress.setLoaded(2);

    const last = updates[updates.length - 1];
    assert.ok(last.speedBps > 0, `expected speedBps > 0, got ${last.speedBps}`);
    assert.equal(last.bytesLoaded, 500_000);
    assert.match(formatSpeed(last.speedBps), /\/s$/);
  });
});

describe('media time (ffmpeg-style)', () => {
  it('formats HH:MM:SS and progress labels', () => {
    assert.equal(formatMediaTime(0), '00:00:00');
    assert.equal(formatMediaTime(65), '00:01:05');
    assert.equal(formatMediaTime(3723), '01:02:03');
    assert.equal(formatMediaTime(5.5, { ms: true }), '00:00:05.50');
    assert.equal(
      formatTimeProgress(323.4, 2400),
      'time=00:05:23.40 / 00:40:00',
    );
  });

  it('tracks media seconds on the progress tracker', () => {
    /** @type {object[]} */
    const updates = [];
    const progress = createProgressTracker((u) => updates.push(u));
    progress.setMediaDuration(600);
    progress.setMediaSeconds(125.5);
    const last = updates[updates.length - 1];
    assert.equal(last.mediaTime, '00:02:05');
    assert.equal(last.mediaTimeTotal, '00:10:00');
    assert.ok(last.percent > 20 && last.percent < 22);
  });
});
