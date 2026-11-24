import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  PALETTE_COMMANDS,
  buildPaletteResults,
  filterItems,
  matchCommands,
} from '../cli/palette.js';

const ITEMS = [
  {
    id: 0,
    url: 'https://www.youtube.com/watch?v=abc',
    outDir: '/tmp/Downloads/01-abc',
    status: 'ready',
    choice: { format: 'mp4' },
  },
  {
    id: 1,
    url: 'https://open.spotify.com/playlist/37i9d',
    outDir: '/tmp/Downloads/02-playlist-37i9d',
    status: 'downloading',
    choice: { format: 'mp3' },
  },
  {
    id: 2,
    url: 'https://www.youtube.com/watch?v=xyz',
    outDir: '/tmp/Downloads/03-xyz',
    status: 'ready',
    chapter: { title: 'Intro', start: 0 },
    choice: { format: 'mp4' },
  },
];

describe('command palette commands', () => {
  it('lists every command for an empty query', () => {
    assert.equal(matchCommands('').length, PALETTE_COMMANDS.length);
  });

  it('matches exact names, aliases, and substrings', () => {
    assert.equal(matchCommands('audio')[0].id, 'audio');
    assert.equal(matchCommands('mp3')[0].id, 'audio');
    assert.equal(matchCommands('mus')[0].id, 'audio');
    assert.equal(matchCommands('best')[0].id, 'best');
    assert.equal(matchCommands('sched')[0].id, 'schedule');
    assert.equal(matchCommands('nothinghere').length, 0);
  });

  it('orders exact matches above substring matches', () => {
    const ids = matchCommands('a').map((c) => c.id);
    assert.ok(ids.includes('audio'));
    assert.ok(ids.includes('add'));
  });
});

describe('palette item filtering', () => {
  it('returns all items for an empty query', () => {
    assert.equal(filterItems(ITEMS, '').length, 3);
  });

  it('matches slug, url, status, format, and chapter title', () => {
    assert.deepEqual(filterItems(ITEMS, '02-playlist').map((i) => i.id), [1]);
    assert.deepEqual(filterItems(ITEMS, 'youtube').map((i) => i.id), [0, 2]);
    assert.deepEqual(filterItems(ITEMS, 'downloading').map((i) => i.id), [1]);
    assert.deepEqual(filterItems(ITEMS, 'mp3').map((i) => i.id), [1]);
    assert.deepEqual(filterItems(ITEMS, 'intro').map((i) => i.id), [2]);
  });
});

describe('palette results', () => {
  it('shows the default commands for an empty query, without items', () => {
    const results = buildPaletteResults('', ITEMS);
    assert.ok(results.length > 0);
    assert.ok(results.every((r) => r.type === 'command'));
    const ids = results.map((r) => r.command?.id);
    assert.ok(ids.includes('audio'));
    assert.ok(ids.includes('video'));
    assert.ok(ids.includes('start'));
  });

  it('offers a quality shortcut for numeric queries', () => {
    const results = buildPaletteResults('720', ITEMS);
    assert.equal(results[0].type, 'quality');
    assert.equal(results[0].value, '720');
    assert.equal(buildPaletteResults('1080p', []).at(0).value, '1080');
  });

  it('mixes command and item matches', () => {
    const results = buildPaletteResults('music', ITEMS);
    assert.equal(results[0].command?.id, 'audio');
    const results2 = buildPaletteResults('abc', ITEMS);
    assert.ok(results2.some((r) => r.type === 'item' && r.item.id === 0));
  });

  it('caps the result list', () => {
    assert.ok(buildPaletteResults('a', ITEMS).length <= 10);
  });
});
