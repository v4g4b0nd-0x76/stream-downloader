import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  interpretDownloadResponse,
  canAnnounceSaved,
  createQueueJob,
  appendHistory,
  appendTrace,
  clearCompletedJobs,
  JobStatus,
} from '../lib/download-queue.js';

describe('download queue helpers', () => {
  it('treats enqueue replies as queued, never saved', () => {
    const interpreted = interpretDownloadResponse({
      ok: true,
      queued: true,
      jobId: 'job_1',
      filename: null,
    });
    assert.equal(interpreted.kind, 'queued');
    assert.equal(interpreted.jobId, 'job_1');
    assert.equal(canAnnounceSaved({ ok: true, queued: true, jobId: 'job_1' }), false);
  });

  it('rejects success without a real filename (undefined saved bug)', () => {
    assert.throws(
      () => interpretDownloadResponse({ ok: true, filename: undefined }),
      /without a filename/,
    );
    assert.throws(
      () => interpretDownloadResponse({ ok: true, filename: '  ' }),
      /without a filename/,
    );
    assert.equal(canAnnounceSaved({ ok: true, filename: undefined }), false);
  });

  it('accepts a completed save with filename', () => {
    const interpreted = interpretDownloadResponse({
      ok: true,
      filename: 'show.ts',
      downloadId: 42,
    });
    assert.equal(interpreted.kind, 'saved');
    assert.equal(interpreted.filename, 'show.ts');
    assert.equal(canAnnounceSaved({ ok: true, filename: 'show.ts', downloadId: 1 }), true);
  });

  it('builds a thought-chain trace and collapses counters', () => {
    let t = [];
    t = appendTrace(t, 'Fetching playlist…');
    t = appendTrace(t, 'Downloaded 1/10 segments');
    t = appendTrace(t, 'Downloaded 2/10 segments');
    t = appendTrace(t, 'Downloaded 2/10 segments');
    t = appendTrace(t, 'Decrypting AES-128…');
    assert.deepEqual(t, [
      'Fetching playlist…',
      'Downloaded 2/10 segments',
      'Decrypting AES-128…',
    ]);
  });

  it('caps history and clears completed from queue', () => {
    let hist = [];
    for (let i = 0; i < 55; i++) {
      hist = appendHistory(hist, { id: `h${i}`, filename: `f${i}.ts`, status: JobStatus.DONE });
    }
    assert.equal(hist.length, 50);
    assert.equal(hist[0].id, 'h54');

    const queue = [
      createQueueJob({ id: 'a', status: JobStatus.QUEUED }),
      createQueueJob({ id: 'b', status: JobStatus.DONE }),
      createQueueJob({ id: 'c', status: JobStatus.DOWNLOADING }),
    ];
    const active = clearCompletedJobs(queue);
    assert.deepEqual(
      active.map((j) => j.id),
      ['a', 'c'],
    );
  });
});
