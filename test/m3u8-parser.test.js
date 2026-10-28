import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePlaylist,
  parseM3u8,
  formatVariantLabel,
  resolveUrl,
} from '../lib/m3u8-parser.js';

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e"
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.4d401f"
mid.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5500000,RESOLUTION=1920x1080,NAME="1080p"
high.m3u8
`;

const MEDIA_TS = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:4.0,
seg0.ts
#EXTINF:4.0,
seg1.ts
#EXTINF:2.0,
seg2.ts
#EXT-X-ENDLIST
`;

const MEDIA_FMP4 = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI="init.mp4"
#EXTINF:6.0,
seg0.m4s
#EXTINF:6.0,
seg1.m4s
#EXT-X-ENDLIST
`;

const MEDIA_ENCRYPTED = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="https://example.com/key.key"
#EXTINF:4.0,
a.ts
#EXT-X-ENDLIST
`;

const MEDIA_LIVE = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXTINF:4.0,
live0.ts
#EXTINF:4.0,
live1.ts
`;

describe('m3u8 parser', () => {
  it('resolves relative URLs', () => {
    assert.equal(
      resolveUrl('seg.ts', 'https://cdn.example/v/playlist.m3u8'),
      'https://cdn.example/v/seg.ts',
    );
  });

  it('parses master playlists sorted by bandwidth', () => {
    const p = parsePlaylist(MASTER, 'https://cdn.example/master.m3u8');
    assert.equal(p.type, 'master');
    assert.equal(p.variants.length, 3);
    assert.equal(p.variants[0].bandwidth, 5500000);
    assert.equal(p.variants[0].url, 'https://cdn.example/high.m3u8');
    assert.match(p.variants[0].label, /1080/);
  });

  it('parses MPEG-TS media playlists', () => {
    const p = parseM3u8(MEDIA_TS, 'https://cdn.example/media.m3u8');
    assert.equal(p.type, 'media');
    assert.equal(p.segments.length, 3);
    assert.equal(p.segmentFormat, 'ts');
    assert.equal(p.hasEndlist, true);
    assert.equal(p.isLive, false);
    assert.equal(p.segments[0].url, 'https://cdn.example/seg0.ts');
  });

  it('parses fMP4 playlists with init map', () => {
    const p = parsePlaylist(MEDIA_FMP4, 'https://cdn.example/f.m3u8');
    assert.equal(p.segmentFormat, 'fmp4');
    assert.ok(p.initSegment);
    assert.equal(p.initSegment.url, 'https://cdn.example/init.mp4');
    assert.equal(p.segments.length, 2);
  });

  it('detects AES-128 encryption with per-segment keys', () => {
    const p = parsePlaylist(MEDIA_ENCRYPTED, 'https://cdn.example/e.m3u8');
    assert.equal(p.encrypted, true);
    assert.equal(p.encryptionMethod, 'AES-128');
    assert.equal(p.supportsAes128, true);
    assert.equal(p.segments[0].key?.method, 'AES-128');
    assert.equal(p.segments[0].key?.uri, 'https://example.com/key.key');
    assert.equal(p.segments[0].key?.mediaSequence, 0);
  });

  it('flags live playlists without ENDLIST', () => {
    const p = parsePlaylist(MEDIA_LIVE, 'https://cdn.example/live.m3u8');
    assert.equal(p.isLive, true);
    assert.equal(p.hasEndlist, false);
  });

  it('formats quality labels', () => {
    assert.match(
      formatVariantLabel({ resolution: '1920x1080', bandwidth: 5200000 }),
      /1080p/,
    );
  });

  it('parses single-variant master playlists and formats resolution label', () => {
    const single = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080
chunklist.m3u8
`;
    const p = parsePlaylist(single, 'https://cdn.example/master.m3u8');
    assert.equal(p.type, 'master');
    assert.equal(p.variants.length, 1);
    assert.match(p.variants[0].label, /1080p · 4\.5 Mbps/);
  });

  it('rejects non-playlists via parseM3u8', () => {
    assert.throws(() => parseM3u8('not a playlist'), /valid HLS/);
  });
});
