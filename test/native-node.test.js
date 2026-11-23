import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createNodeNativeBridge } from '../engine/native-node.js';

const FAKE_HOST = String.raw`
let buf = Buffer.alloc(0);
function send(obj) {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}
function handle(msg) {
  if (msg.action === 'check') {
    send({
      action: 'check',
      ok: true,
      available: true,
      ytdlp: '/fake/yt-dlp',
      version: 'test-1',
      spotdl: true,
      spotdlVersion: '4.6.0',
      ffmpeg: true,
    });
    return;
  }
  if (msg.action === 'download') {
    send({ type: 'progress', jobId: msg.jobId, percent: 50, message: 'half' });
    send({
      type: 'done',
      jobId: msg.jobId,
      ok: true,
      filename: 'video.mp4',
      path: '/tmp/video.mp4',
      count: 1,
    });
    return;
  }
  if (msg.action === 'spotify_download') {
    send({
      type: 'progress',
      jobId: msg.jobId,
      percent: 25,
      itemIndex: 1,
      itemCount: 4,
      message: 'track 1',
    });
    send({
      type: 'done',
      jobId: msg.jobId,
      ok: true,
      filename: '4 tracks',
      path: '/tmp/music',
      count: 4,
    });
  }
}
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32LE(0);
    if (buf.length < 4 + len) return;
    const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
    buf = buf.subarray(4 + len);
    handle(msg);
  }
});
`;

describe('Node native bridge', () => {
  it('checks and downloads through the length-prefixed protocol', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-native-'));
    const host = path.join(tmp, 'fake-host.mjs');
    fs.writeFileSync(host, FAKE_HOST, 'utf8');

    const native = createNodeNativeBridge({
      python: process.execPath,
      hostScript: host,
    });

    const check = await native.check();
    assert.equal(check.available, true);
    assert.equal(check.spotdl, true);
    assert.equal(check.spotdlVersion, '4.6.0');

    const progress = [];
    const result = await native.download(
      {
        jobId: 'job-1',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        format: 'mp4',
        quality: '1080p',
        outputDir: tmp,
      },
      { onProgress: (p) => progress.push(p) },
    );

    assert.equal(result.filename, 'video.mp4');
    assert.equal(result.path, '/tmp/video.mp4');
    assert.equal(progress.length, 1);
    assert.equal(progress[0].percent, 50);

    const spotifyProgress = [];
    const spotify = await native.downloadSpotify(
      {
        jobId: 'job-2',
        url: 'https://open.spotify.com/playlist/abc',
        format: 'mp3',
        bitrate: '128k',
        outputDir: tmp,
      },
      { onProgress: (p) => spotifyProgress.push(p) },
    );

    assert.equal(spotify.count, 4);
    assert.equal(spotify.filename, '4 tracks');
    assert.equal(spotifyProgress[0].itemIndex, 1);
    assert.equal(spotifyProgress[0].itemCount, 4);
  });
});
