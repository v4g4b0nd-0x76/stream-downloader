import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMediaRequest,
  looksLikeHlsBody,
  detectionRank,
} from '../lib/smart-detect.js';
import { mergeSettings, applyFilenameTemplate } from '../lib/settings.js';

describe('smart detection', () => {
  it('detects classic m3u8 URLs', () => {
    const d = classifyMediaRequest('https://cdn.example/video/index.m3u8');
    assert.equal(d.kind, 'hls');
    assert.equal(d.downloadable, true);
  });

  it('detects HLS by content-type without extension', () => {
    const d = classifyMediaRequest('https://cdn.example/playlist', {
      contentType: 'application/vnd.apple.mpegurl',
    });
    assert.equal(d.kind, 'hls');
  });

  it('detects HLS path heuristics when smart', () => {
    const d = classifyMediaRequest('https://cdn.example/hls/master/stream.m3u8?token=1');
    assert.equal(d.kind, 'hls');
  });

  it('detects progressive mp4 and skips tiny files', () => {
    const big = classifyMediaRequest('https://cdn.example/film.mp4', {
      contentLength: 5_000_000,
    });
    assert.equal(big.kind, 'progressive');

    const tiny = classifyMediaRequest('https://cdn.example/pixel.mp4', {
      contentLength: 1200,
    });
    assert.equal(tiny, null);
  });

  it('detects DASH as non-downloadable', () => {
    const d = classifyMediaRequest('https://cdn.example/manifest.mpd');
    assert.equal(d.kind, 'dash');
    assert.equal(d.downloadable, false);
  });

  it('ignores analytics noise', () => {
    assert.equal(
      classifyMediaRequest('https://www.google-analytics.com/video.mp4'),
      null,
    );
  });

  it('sniffs HLS bodies', () => {
    assert.equal(looksLikeHlsBody('#EXTM3U\n#EXTINF:1,\na.ts\n'), true);
    assert.equal(looksLikeHlsBody('<html></html>'), false);
  });

  it('ranks HLS masters above progressive', () => {
    const hls = detectionRank({ kind: 'hls', confidence: 0.9, parsed: { type: 'master' } });
    const prog = detectionRank({ kind: 'progressive', confidence: 0.9 });
    assert.ok(hls > prog);
  });
});

describe('settings helpers', () => {
  it('clamps concurrency and merges proxy', () => {
    const s = mergeSettings({ concurrency: 99, proxy: { enabled: true, port: 9050 } });
    assert.equal(s.concurrency, 16);
    assert.equal(s.proxy.enabled, true);
    assert.equal(s.proxy.port, 9050);
    assert.equal(s.proxy.host, '127.0.0.1');
  });

  it('applies filename templates', () => {
    const name = applyFilenameTemplate('{title}-{date}.{ext}', {
      title: 'My Cool Video!',
      url: 'https://cdn.example/a.m3u8',
      ext: 'ts',
    });
    assert.match(name, /^My_Cool_Video-\d{4}-\d{2}-\d{2}\.ts$/);
  });
});
