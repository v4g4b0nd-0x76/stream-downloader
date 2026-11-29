import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  extractPageMedia,
  pageMediaId,
  qualityFromUrl,
} from '../lib/page-media.js';

const PAGE = `<!doctype html>
<html><head>
<title>Clip Title.mp4 - Site.com</title>
<meta property="og:title" content="Clip Title.mp4">
</head><body>
<script>
window.player = {
  "sources": [
    "https:\\/\\/cdn.test\\/212\\/63\\/34\\/6334885\\/clip-mp4-480p.mp4?rs=118k&amp;rb=2675k&amp;secure=AAAA==,1795769240",
    "https://cdn.test/212/63/34/6334885/clip-mp4-360p.mp4?rs=118k&amp;rb=2675k&amp;secure=BBBB==,1795769240",
    "https://cdn.test/212/63/34/6334885/clip-mp4-720p.mp4?secure=CCCC==,1795769240",
    "https://cdn.test/212/63/34/6334885/clip-mp4-720p.mp4?secure=STALE==,1795760000"
  ]
};
</script>
<video src="/212/63/34/6334885/clip-mp4-1080p.mp4?secure=DDDD==,1795769240"></video>
<a href="https://cdn.test/999/99/99/9999999/trailer.mp4?secure=EEEE==,1795769240">trailer</a>
</body></html>`;

describe('page media extraction', () => {
  it('pulls signed media URLs, decodes escapes, and keeps the freshest token', () => {
    const page = extractPageMedia(
      PAGE,
      'https://www.site.test/videos/Clip-Title.mp4/video6334885',
    );

    assert.equal(page.title, 'Clip Title');
    const urls = page.items.map((item) => item.url);
    assert.equal(page.items.length, 4);

    assert.ok(urls[0].includes('clip-mp4-1080p.mp4'));
    assert.ok(urls[1].includes('clip-mp4-720p.mp4'));
    assert.ok(urls[2].includes('clip-mp4-480p.mp4'));
    assert.ok(urls[3].includes('clip-mp4-360p.mp4'));

    // &amp; is decoded and the first (freshest) token wins per pathname.
    assert.ok(urls[2].includes('secure=AAAA==,1795769240'));
    assert.ok(!urls.some((url) => url.includes('STALE')));

    // Unrelated ids (trailers, related clips) are dropped.
    assert.ok(!urls.some((url) => url.includes('9999999')));
    assert.deepEqual(
      page.items.filter((item) => item.kind === 'progressive').map((i) => i.label),
      ['1080p', '720p', '480p', '360p'],
    );
  });

  it('keeps every media URL when the page URL carries no id', () => {
    const page = extractPageMedia(PAGE, 'https://www.site.test/watch');
    assert.equal(page.items.length, 5);
    assert.ok(page.items.some((item) => item.url.includes('9999999')));
  });

  it('recognizes HLS playlists embedded in a page', () => {
    const page = extractPageMedia(
      '<script>var src = "https://cdn.test/hls/master.m3u8?token=abc";</script>',
      'https://www.site.test/watch/1',
    );
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].kind, 'hls');
  });

  it('parses quality labels and page ids', () => {
    assert.equal(qualityFromUrl('https://cdn.test/a/clip-480p.mp4'), 480);
    assert.equal(qualityFromUrl('https://cdn.test/a/clip_2160p_60fps.mp4'), 2160);
    assert.equal(qualityFromUrl('https://cdn.test/a/1280x720.mp4'), 720);
    assert.equal(qualityFromUrl('https://cdn.test/a/clip.mp4'), 0);
    assert.equal(pageMediaId('https://www.site.test/videos/x/video6334885'), '6334885');
    assert.equal(pageMediaId('https://www.site.test/212/63/34/6334885/'), '6334885');
    assert.equal(pageMediaId('https://www.site.test/watch'), '');
  });
});
