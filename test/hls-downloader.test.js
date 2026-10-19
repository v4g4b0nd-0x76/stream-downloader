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
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:2.0,
https://cdn.test/h0.ts
#EXTINF:2.0,
https://cdn.test/h1.ts
#EXTINF:2.0,
https://cdn.test/h2.ts
#EXTINF:2.0,
https://cdn.test/h3.ts
#EXT-X-ENDLIST
`;

const MEDIA_STUB = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXTINF:2.0,
https://cdn.test/stub.ts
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

const MASTER_WITH_STUB = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080
https://cdn.test/stub-variant.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720
https://cdn.test/high.m3u8
`;

/** @type {Record<string, string|Uint8Array>} */
const FIXTURES = {
  'https://cdn.test/master.m3u8': MASTER,
  'https://cdn.test/master-stub.m3u8': MASTER_WITH_STUB,
  'https://cdn.test/high.m3u8': MEDIA_HIGH,
  'https://cdn.test/low.m3u8': MEDIA_HIGH,
  'https://cdn.test/stub-variant.m3u8': `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-ENDLIST
`,
  'https://cdn.test/fmp4.m3u8': MEDIA_FMP4,
  'https://cdn.test/h0.ts': new Uint8Array([0x47, 1]),
  'https://cdn.test/h1.ts': new Uint8Array([0x47, 2]),
  'https://cdn.test/h2.ts': new Uint8Array([0x47, 3]),
  'https://cdn.test/h3.ts': new Uint8Array([0x47, 4]),
  'https://cdn.test/stub.ts': new Uint8Array([0x47, 9]),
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

  it('downloads ALL VOD segments into the output blob', async () => {
    const messages = [];
    const result = await downloadHls({
      masterUrl: 'https://cdn.test/master.m3u8',
      selectedVariantUrl: 'https://cdn.test/high.m3u8',
      fetchImpl: mockFetch,
      format: 'auto',
      onProgress: (p) => messages.push(p.message || ''),
    });
    assert.equal(result.format, 'ts');
    assert.ok(result.filename && result.filename.endsWith('.ts'));
    assert.equal(result.segmentCount, 4);
    assert.equal(result.complete, true);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    assert.deepEqual([...bytes], [0x47, 1, 0x47, 2, 0x47, 3, 0x47, 4]);
    assert.ok(
      messages.some((m) => /time=\d{2}:\d{2}:\d{2}/i.test(m) || /Downloading/i.test(m)),
      `expected time= progress in messages, got: ${JSON.stringify(messages)}`,
    );
  });

  it('passes selectedVariantUrl for 1080p-style picks', async () => {
    const result = await downloadHls({
      masterUrl: 'https://cdn.test/master.m3u8',
      selectedVariantUrl: 'https://cdn.test/high.m3u8',
      fetchImpl: mockFetch,
    });
    assert.ok(typeof result.filename === 'string' && result.filename.length > 0);
    assert.equal(result.segmentCount, 4);
  });

  it('skips stub variants and picks a complete media playlist', async () => {
    const result = await downloadHls({
      masterUrl: 'https://cdn.test/master-stub.m3u8',
      fetchImpl: mockFetch,
    });
    assert.equal(result.segmentCount, 4);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    assert.equal(bytes.length, 8);
  });

  it('downloads fMP4 init + all segments', async () => {
    const result = await downloadHls({
      mediaUrl: 'https://cdn.test/fmp4.m3u8',
      fetchImpl: mockFetch,
    });
    assert.equal(result.format, 'mp4');
    assert.ok(result.filename.endsWith('.mp4'));
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    assert.deepEqual([...bytes], [0xff, 0x01, 0xaa, 0xbb]);
  });

  it('polls live playlists until ENDLIST appears', async () => {
    let mediaHits = 0;
    const liveFetch = async (url) => {
      if (url === 'https://cdn.test/live.m3u8') {
        mediaHits += 1;
        let text;
        if (mediaHits === 1) {
          text = `#EXTM3U
#EXT-X-TARGETDURATION:1
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:1.0,
https://cdn.test/l0.ts
`;
        } else if (mediaHits === 2) {
          text = `#EXTM3U
#EXT-X-TARGETDURATION:1
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:1.0,
https://cdn.test/l0.ts
#EXTINF:1.0,
https://cdn.test/l1.ts
`;
        } else {
          text = `#EXTM3U
#EXT-X-TARGETDURATION:1
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:1.0,
https://cdn.test/l0.ts
#EXTINF:1.0,
https://cdn.test/l1.ts
#EXTINF:1.0,
https://cdn.test/l2.ts
#EXT-X-ENDLIST
`;
        }
        return {
          ok: true,
          status: 200,
          text: async () => text,
          arrayBuffer: async () => new TextEncoder().encode(text).buffer,
        };
      }
      const map = {
        'https://cdn.test/l0.ts': new Uint8Array([0x10]),
        'https://cdn.test/l1.ts': new Uint8Array([0x11]),
        'https://cdn.test/l2.ts': new Uint8Array([0x12]),
      };
      const body = map[url];
      if (!body) {
        return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        arrayBuffer: async () =>
          body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    };

    // Speed up sleeps used by live poller
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 5, ...args);

    try {
      const messages = [];
      const result = await downloadHls({
        mediaUrl: 'https://cdn.test/live.m3u8',
        fetchImpl: liveFetch,
        maxLiveSeconds: 60,
        onProgress: (p) => messages.push(p.message || ''),
      });
      assert.equal(result.segmentCount, 3);
      assert.equal(result.complete, true);
      assert.ok(typeof result.filename === 'string' && result.filename.length > 0);
      const bytes = new Uint8Array(await result.blob.arrayBuffer());
      assert.deepEqual([...bytes], [0x10, 0x11, 0x12]);
      assert.ok(messages.some((m) => /capturing until stream ends/i.test(m)));
      assert.ok(mediaHits >= 3);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  it('fails loudly when media playlist has zero segments', async () => {
    const emptyFetch = async (url) => {
      if (url.endsWith('.m3u8')) {
        const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-ENDLIST
`;
        return {
          ok: true,
          status: 200,
          text: async () => text,
          arrayBuffer: async () => new TextEncoder().encode(text).buffer,
        };
      }
      return mockFetch(url);
    };
    await assert.rejects(
      () => downloadHls({ mediaUrl: 'https://cdn.test/empty.m3u8', fetchImpl: emptyFetch }),
      /no segments/i,
    );
  });
});
