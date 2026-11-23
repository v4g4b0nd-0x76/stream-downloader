import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSameHlsGroup,
  mergeHlsStreamList,
  consolidateHlsStreams,
} from '../lib/stream-groups.js';

function media(url, { pageUrl = 'https://site.test/watch', segments = 1 } = {}) {
  return {
    kind: 'hls',
    url,
    pageUrl,
    tabId: 1,
    title: 'Page',
    confidence: 0.9,
    label: 'HLS',
    parsed: {
      type: 'media',
      segments: Array.from({ length: segments }, (_, i) => ({
        url: `${url}-${i}.ts`,
        duration: 2,
      })),
    },
  };
}

function master(url, variants, { pageUrl = 'https://site.test/watch' } = {}) {
  return {
    kind: 'hls',
    url,
    pageUrl,
    tabId: 1,
    title: 'Page',
    confidence: 0.96,
    label: 'HLS Master',
    downloadable: true,
    variants,
    parsed: { type: 'master', variants },
  };
}

const v = (url, bandwidth) => ({ url, bandwidth, label: `${bandwidth}k` });

describe('HLS stream grouping', () => {
  it('treats HLS from the same page as one group', () => {
    assert.equal(isSameHlsGroup(media('a'), media('b')), true);
    assert.equal(
      isSameHlsGroup(media('a', { pageUrl: '/one' }), media('b', { pageUrl: '/two' })),
      false,
    );
    assert.equal(
      isSameHlsGroup(
        media('a', { pageUrl: 'https://site.test/watch#comments' }),
        media('b', { pageUrl: 'https://site.test/watch' }),
      ),
      true,
    );
    assert.equal(isSameHlsGroup(media('a'), { kind: 'progressive' }), false);
  });

  it('keeps one card for duplicate media playlists and prefers the fuller one', () => {
    const first = media('https://cdn.test/v1.m3u8', { segments: 2 });
    const second = media('https://cdn.test/v2.m3u8', { segments: 8 });

    const { list, changed } = mergeHlsStreamList([first], second);
    assert.equal(changed, true);
    assert.equal(list.length, 1);
    assert.equal(list[0].url, second.url);
    assert.equal(list[0].parsed.segments.length, 8);
  });

  it('replaces an early media playlist with the detected master', () => {
    const early = media('https://cdn.test/360p/index.m3u8', { segments: 10 });
    const variants = [v('https://cdn.test/1080p/index.m3u8', 5000000), v('https://cdn.test/720p/index.m3u8', 2500000)];
    const m = master('https://cdn.test/master.m3u8', variants);

    const { list, changed } = mergeHlsStreamList([early], m);
    assert.equal(changed, true);
    assert.equal(list.length, 1);
    assert.equal(list[0].url, m.url);
    assert.equal(list[0].parsed.type, 'master');
    assert.equal(list[0].variants.length, 2);
  });

  it('ignores media playlists that arrive after the master', () => {
    const variants = [v('https://cdn.test/1080p/index.m3u8', 5000000)];
    const m = master('https://cdn.test/master.m3u8', variants);
    const child = media(variants[0].url, { segments: 12 });

    const { list, changed } = mergeHlsStreamList([m], child);
    assert.equal(changed, false);
    assert.equal(list.length, 1);
    assert.equal(list[0].url, m.url);
  });

  it('combines variants from two masters without creating a second card', () => {
    const m1 = master('https://cdn.test/master-a.m3u8', [
      v('https://cdn.test/a/1080.m3u8', 5000000),
      v('https://cdn.test/a/720.m3u8', 2500000),
    ]);
    const m2 = master('https://cdn.test/master-b.m3u8', [
      v('https://cdn.test/a/720.m3u8', 2500000),
      v('https://cdn.test/a/480.m3u8', 1200000),
    ]);

    const { list } = mergeHlsStreamList([m1], m2);
    assert.equal(list.length, 1);
    assert.equal(list[0].variants.length, 3);
  });

  it('keeps distinct pages as separate cards', () => {
    const one = media('https://cdn.test/one.m3u8', { pageUrl: 'https://site.test/one' });
    const two = media('https://cdn.test/two.m3u8', { pageUrl: 'https://site.test/two' });

    const { list } = mergeHlsStreamList([one], two);
    assert.equal(list.length, 2);
  });

  it('collapses duplicates already stored and leaves other kinds alone', () => {
    const variants = [v('https://cdn.test/1080p/index.m3u8', 5000000)];
    const m = master('https://cdn.test/master.m3u8', variants);
    const child = media(variants[0].url, { segments: 30 });
    const progressive = { kind: 'progressive', url: 'https://cdn.test/file.mp4', pageUrl: m.pageUrl };

    const list = consolidateHlsStreams([m, child, progressive]);
    assert.equal(list.length, 2);
    assert.equal(list[0].url, m.url);
    assert.equal(list[1].kind, 'progressive');
  });
});
