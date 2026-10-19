import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  concatFmp4,
  concatTs,
  buildOutput,
  resolveOutputFormat,
  suggestFilename,
} from '../download/muxer.js';

function buf(...bytes) {
  return Uint8Array.from(bytes).buffer;
}

describe('muxer', () => {
  it('concatenates fMP4 init + segments', async () => {
    const out = concatFmp4({
      init: buf(1, 2),
      segments: [buf(3, 4), buf(5)],
    });
    assert.equal(out.format, 'mp4');
    assert.equal(out.mimeType, 'video/mp4');
    assert.equal(out.bytes, 5);
    const bytes = new Uint8Array(await out.blob.arrayBuffer());
    assert.deepEqual([...bytes], [1, 2, 3, 4, 5]);
  });

  it('concatenates MPEG-TS segments', async () => {
    const out = concatTs({ segments: [buf(9, 9), buf(8)] });
    assert.equal(out.format, 'ts');
    assert.equal(out.mimeType, 'video/mp2t');
    const bytes = new Uint8Array(await out.blob.arrayBuffer());
    assert.deepEqual([...bytes], [9, 9, 8]);
  });

  it('resolves output formats safely without remux', () => {
    assert.equal(resolveOutputFormat('fmp4', 'auto').format, 'mp4');
    assert.equal(resolveOutputFormat('ts', 'auto').format, 'ts');
    const forced = resolveOutputFormat('ts', 'mp4');
    assert.equal(forced.format, 'ts');
    assert.match(forced.warning || '', /transmuxer/i);
  });

  it('buildOutput picks the right path', async () => {
    const mp4 = buildOutput({
      segmentFormat: 'fmp4',
      preferred: 'auto',
      init: buf(1),
      segments: [buf(2)],
    });
    assert.equal(mp4.extension, 'mp4');

    const ts = buildOutput({
      segmentFormat: 'ts',
      preferred: 'mp4',
      segments: [buf(3)],
    });
    assert.equal(ts.extension, 'ts');
    assert.ok(ts.warning);
  });

  it('suggests safe filenames', () => {
    assert.equal(
      suggestFilename('https://cdn.example/path/show-s01e02.m3u8', 'mp4'),
      'show-s01e02.mp4',
    );
  });
});
