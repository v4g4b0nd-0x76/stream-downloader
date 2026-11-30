import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeSearchResults,
  searchSources,
} from '../engine/search.js';

describe('cross-platform search', () => {
  it('normalizes, dedupes, and drops malformed results', () => {
    const results = normalizeSearchResults({
      results: [
        {
          url: 'https://www.youtube.com/watch?v=abc',
          title: 'Song A',
          source: 'youtube',
          sourceLabel: 'YouTube',
          duration: 123,
        },
        {
          url: 'https://www.youtube.com/watch?v=abc&t=10',
          title: 'Song A duplicate',
          source: 'youtube',
        },
        { url: 'not-a-url', title: 'Bad' },
        {
          url: 'https://soundcloud.com/a/track',
          title: 'Track B',
          source: 'soundcloud',
          sourceLabel: 'SoundCloud',
        },
      ],
    });

    assert.equal(results.length, 2);
    assert.equal(results[0].title, 'Song A');
    assert.equal(results[0].platform, 'youtube');
    assert.equal(results[1].platformLabel, 'SoundCloud');
  });

  it('sends native search targets and returns results', async () => {
    let payload;
    const native = {
      search: async (request) => {
        payload = request;
        return {
          results: [
            {
              url: 'https://www.youtube.com/watch?v=abc',
              title: 'Song A',
              source: 'youtube',
              sourceLabel: 'YouTube',
            },
          ],
        };
      },
    };

    const results = await searchSources('lofi', { native, limit: 5 });
    assert.equal(results.length, 1);
    assert.equal(payload.query, 'lofi');
    assert.ok(payload.targets.some((target) => target.id === 'youtube'));
    assert.ok(payload.targets.some((target) => target.id === 'soundcloud'));
    assert.ok(!payload.targets.some((target) => target.id === 'pornhub'));
  });

  it('requires the native bridge', async () => {
    await assert.rejects(
      () => searchSources('anything'),
      /native bridge/i,
    );
  });
});
