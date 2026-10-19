import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { downloadHls } from '../download/hls-downloader.js';
import { mediaSequenceToIv, parsePlaylist } from '../lib/m3u8-parser.js';
import { decryptAes128Segment, clearKeyCache } from '../download/aes-decrypt.js';

function pkcs7Pad(data) {
  const pad = 16 - (data.length % 16);
  const out = Buffer.concat([data, Buffer.alloc(pad, pad)]);
  return out;
}

function aes128Encrypt(plain, key, iv) {
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  cipher.setAutoPadding(false);
  const padded = pkcs7Pad(Buffer.from(plain));
  return Buffer.concat([cipher.update(padded), cipher.final()]);
}

describe('AES-128 HLS decrypt', () => {
  const keyBytes = randomBytes(16);
  const plain = Buffer.from([0x47, 0x40, 0x00, 0x10, 0xaa, 0xbb, 0xcc, 0xdd]);

  /** @type {Buffer} */
  let cipherBuf;

  before(() => {
    const iv = Buffer.from(mediaSequenceToIv(0));
    cipherBuf = aes128Encrypt(plain, keyBytes, iv);
  });

  it('decrypts a single segment with Web Crypto', async () => {
    clearKeyCache();
    const keyUri = 'https://cdn.test/unit-key';
    const fetchImpl = async (url) => {
      if (url === keyUri) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + 16),
        };
      }
      throw new Error('unexpected ' + url);
    };

    const out = await decryptAes128Segment(
      cipherBuf.buffer.slice(cipherBuf.byteOffset, cipherBuf.byteOffset + cipherBuf.byteLength),
      { method: 'AES-128', uri: keyUri, mediaSequence: 0 },
      fetchImpl,
    );
    assert.deepEqual([...new Uint8Array(out)], [...plain]);
  });

  it('downloads and decrypts an AES-128 playlist end-to-end', async () => {
    clearKeyCache();
    const playlist = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.test/unit-key"
#EXTINF:2.0,
https://cdn.test/enc0.ts
#EXT-X-ENDLIST
`;

    const parsed = parsePlaylist(playlist, 'https://cdn.test/aes.m3u8');
    assert.equal(parsed.supportsAes128, true);

    const fixtures = {
      'https://cdn.test/aes.m3u8': playlist,
      'https://cdn.test/unit-key': keyBytes,
      'https://cdn.test/enc0.ts': cipherBuf,
    };

    const fetchImpl = async (url) => {
      const body = fixtures[url];
      if (body == null) return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
      if (typeof body === 'string') {
        return {
          ok: true,
          status: 200,
          text: async () => body,
          arrayBuffer: async () => new TextEncoder().encode(body).buffer,
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        arrayBuffer: async () =>
          body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    };

    const result = await downloadHls({
      mediaUrl: 'https://cdn.test/aes.m3u8',
      fetchImpl,
    });
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    assert.deepEqual([...bytes], [...plain]);
    assert.ok(result.warnings.some((w) => /AES-128/i.test(w)));
  });

  it('rejects SAMPLE-AES', async () => {
    const playlist = `#EXTM3U
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="https://cdn.test/unit-key"
#EXTINF:2.0,
https://cdn.test/enc0.ts
#EXT-X-ENDLIST
`;
    const fetchImpl = async (url) => {
      if (url.includes('m3u8') || url.includes('aes')) {
        return { ok: true, status: 200, text: async () => playlist, arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => cipherBuf.buffer };
    };
    await assert.rejects(
      () => downloadHls({ mediaUrl: 'https://cdn.test/sample.m3u8', fetchImpl }),
      /SAMPLE-AES|not supported/i,
    );
  });
});
