import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  interpretDownloadResponse,
  canAnnounceSaved,
  createQueueJob,
  appendHistory,
  appendTrace,
  clearCompletedJobs,
  cancelJob,
  hasRunningJob,
  countRunningJobs,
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

  it('supports parallel downloads and concurrency checking', () => {
    const queue = [
      createQueueJob({ id: 'j1', status: JobStatus.DOWNLOADING }),
      createQueueJob({ id: 'j2', status: JobStatus.SAVING }),
      createQueueJob({ id: 'j3', status: JobStatus.QUEUED }),
      createQueueJob({ id: 'j4', status: JobStatus.QUEUED }),
    ];

    assert.equal(countRunningJobs(queue), 2);
    // Limit of 2 is reached:
    assert.equal(hasRunningJob(queue, 2), true);
    // Limit of 3 is not reached:
    assert.equal(hasRunningJob(queue, 3), false);

    // Cancel job j1 only:
    const { queue: nextQueue, cancelled } = cancelJob(queue, 'j1');
    assert.equal(cancelled, true);
    assert.equal(countRunningJobs(nextQueue), 1);
    assert.equal(nextQueue.find((j) => j.id === 'j1')?.status, JobStatus.CANCELLED);
    assert.equal(nextQueue.find((j) => j.id === 'j2')?.status, JobStatus.SAVING);
  });
});
