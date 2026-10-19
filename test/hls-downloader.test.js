import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { downloadHls, inspectPlaylist } from '../download/hls-downloader.js';

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360
https://cdn.test/low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720
https://cdn.test/high.m3u8
`;

const MEDIA_HIGH = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXTINF:2.0,
https://cdn.test/h0.ts
#EXTINF:2.0,
https://cdn.test/h1.ts
#EXT-X-ENDLIST
`;

const MEDIA_FMP4 = `#EXTM3U
#EXT-X-MAP:URI="https://cdn.test/init.mp4"
#EXTINF:2.0,
https://cdn.test/a.m4s
#EXTINF:2.0,
https://cdn.test/b.m4s
#EXT-X-ENDLIST
`;

const MEDIA_AES = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.test/key"
#EXTINF:2.0,
https://cdn.test/e0.ts
#EXT-X-ENDLIST
`;

/** @type {Record<string, string|Uint8Array>} */
const FIXTURES = {
  'https://cdn.test/master.m3u8': MASTER,
  'https://cdn.test/high.m3u8': MEDIA_HIGH,
  'https://cdn.test/low.m3u8': MEDIA_HIGH,
  'https://cdn.test/fmp4.m3u8': MEDIA_FMP4,
  'https://cdn.test/aes.m3u8': MEDIA_AES,
  'https://cdn.test/h0.ts': new Uint8Array([0x47, 1, 2]),
  'https://cdn.test/h1.ts': new Uint8Array([0x47, 3, 4]),
  'https://cdn.test/init.mp4': new Uint8Array([0xff, 0x01]),
  'https://cdn.test/a.m4s': new Uint8Array([0xaa]),
  'https://cdn.test/b.m4s': new Uint8Array([0xbb]),
};

function mockFetch(url) {
  const body = FIXTURES[url];
  if (body == null) {
    return Promise.resolve({
      ok: false,
      status: 404,
      text: async () => '',
      arrayBuffer: async () => new ArrayBuffer(0),
    });
  }
  if (typeof body === 'string') {
    return Promise.resolve({
      ok: true,
      status: 200,
      text: async () => body,
      arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    });
  }
  return Promise.resolve({
    ok: true,
    status: 200,
    text: async () => '',
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  });
}

describe('hls downloader', () => {
  it('inspects master playlists with quality labels', async () => {
    const info = await inspectPlaylist('https://cdn.test/master.m3u8', mockFetch);
    assert.equal(info.type, 'master');
    assert.equal(info.variants.length, 2);
    assert.equal(info.variants[0].bandwidth, 4000000);
    assert.match(info.variants[0].label, /720/);
  });

  it('downloads MPEG-TS as concatenated .ts', async () => {
    const result = await downloadHls({
      masterUrl: 'https://cdn.test/master.m3u8',
      selectedVariantUrl: 'https://cdn.test/high.m3u8',
      fetchImpl: mockFetch,
      format: 'auto',
    });
    assert.equal(result.format, 'ts');
    assert.equal(result.mimeType, 'video/mp2t');
    assert.ok(result.filename.endsWith('.ts'));
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    assert.deepEqual([...bytes], [0x47, 1, 2, 0x47, 3, 4]);
  });

  it('downloads fMP4 as concatenated .mp4', async () => {
    const result = await downloadHls({
      mediaUrl: 'https://cdn.test/fmp4.m3u8',
      fetchImpl: mockFetch,
    });
    assert.equal(result.format, 'mp4');
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    assert.deepEqual([...bytes], [0xff, 0x01, 0xaa, 0xbb]);
  });

  it('rejects encrypted streams', async () => {
    await assert.rejects(
      () =>
        downloadHls({
          mediaUrl: 'https://cdn.test/aes.m3u8',
          fetchImpl: mockFetch,
        }),
      /Encrypted HLS/,
    );
  });
});
