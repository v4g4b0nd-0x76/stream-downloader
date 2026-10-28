import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  concatFmp4,
  concatTs,
  buildOutput,
  resolveOutputFormat,
  suggestFilename,
  resolveAudioContainer,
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

  it('resolves audio output formats safely (m4a for fmp4, ts for ts, mp3 for unknown/true mp3)', () => {
    const fmp4Audio = resolveOutputFormat('fmp4', 'mp3');
    assert.equal(fmp4Audio.format, 'm4a');
    assert.equal(fmp4Audio.extension, 'm4a');
    assert.equal(fmp4Audio.mimeType, 'audio/mp4');
    assert.ok(fmp4Audio.warning);

    const tsAudio = resolveOutputFormat('ts', 'm4a');
    assert.equal(tsAudio.format, 'ts');
    assert.equal(tsAudio.extension, 'ts');
    assert.equal(tsAudio.mimeType, 'video/mp2t');

    const pureMp3 = resolveOutputFormat('unknown', 'mp3');
    assert.equal(pureMp3.format, 'mp3');
    assert.equal(pureMp3.extension, 'mp3');
    assert.equal(pureMp3.mimeType, 'audio/mpeg');
  });

  it('correctly sniffs audio containers and avoids invalid mp3 renaming', () => {
    const webmChunk = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]);
    const webmRes = resolveAudioContainer(webmChunk, 'audio/webm', 'mp3');
    assert.equal(webmRes.format, 'opus');
    assert.equal(webmRes.extension, 'opus');
    assert.equal(webmRes.mimeType, 'audio/webm');
    assert.ok(webmRes.warning);

    const ftypChunk = new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    const ftypRes = resolveAudioContainer(ftypChunk, 'audio/mp4', 'mp3');
    assert.equal(ftypRes.format, 'm4a');
    assert.equal(ftypRes.extension, 'm4a');
    assert.equal(ftypRes.mimeType, 'audio/mp4');
    assert.ok(ftypRes.warning);

    // AAC ADTS header (0xFF 0xF1) must resolve to .aac, NOT .mp3
    const adtsChunk = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f]);
    const adtsRes = resolveAudioContainer(adtsChunk, 'audio/aac', 'mp3');
    assert.equal(adtsRes.format, 'aac');
    assert.equal(adtsRes.extension, 'aac');
    assert.equal(adtsRes.mimeType, 'audio/aac');
    assert.ok(adtsRes.warning);

    // True MP3 ID3 tag
    const id3Chunk = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
    const id3Res = resolveAudioContainer(id3Chunk, 'audio/mpeg', 'mp3');
    assert.equal(id3Res.format, 'mp3');
    assert.equal(id3Res.extension, 'mp3');
    assert.equal(id3Res.mimeType, 'audio/mpeg');
    assert.equal(id3Res.warning, undefined);

    // True MP3 frame sync (Layer III: 0xFF 0xFB)
    const mp3FrameChunk = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
    const mp3FrameRes = resolveAudioContainer(mp3FrameChunk, 'audio/mpeg', 'mp3');
    assert.equal(mp3FrameRes.format, 'mp3');
    assert.equal(mp3FrameRes.extension, 'mp3');
    assert.equal(mp3FrameRes.mimeType, 'audio/mpeg');
    assert.equal(mp3FrameRes.warning, undefined);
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
