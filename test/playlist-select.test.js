import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPlaylistItems,
  evaluateExpression,
  filterEntryIndexes,
  formatEntryLine,
  parseDurationValue,
  parseIndexList,
  selectClause,
} from '../lib/playlist-select.js';

const ENTRIES = [
  { index: 1, title: 'One Night/All Night', uploader: 'Justice', duration: 277 },
  { index: 2, title: 'Two (Remix)', uploader: 'Daft Punk', duration: 400 },
  { index: 3, title: 'Neverender', uploader: 'Justice', duration: 267 },
  { index: 4, title: 'Love Story', uploader: 'Tame Impala', duration: 300 },
  { index: 5, title: 'Inner Light', uploader: 'Elderbrook', duration: 258 },
];

describe('playlist selection', () => {
  it('parses index lists and ranges', () => {
    assert.deepEqual(parseIndexList('1-3, 5', 5), [1, 2, 3, 5]);
    assert.deepEqual(parseIndexList('3-1', 5), [1, 2, 3]);
    assert.deepEqual(parseIndexList('20', 5), []);
    assert.deepEqual(parseIndexList('', 5), []);
    assert.equal(parseIndexList('1-x', 5), null);
  });

  it('builds compact playlist-items strings', () => {
    assert.equal(buildPlaylistItems([1, 2, 3, 5, 7, 8]), '1-3,5,7-8');
    assert.equal(buildPlaylistItems([4]), '4');
    assert.equal(buildPlaylistItems([]), '');
  });

  it('parses durations', () => {
    assert.equal(parseDurationValue('5m'), 300);
    assert.equal(parseDurationValue('90s'), 90);
    assert.equal(parseDurationValue('1h30m'), 5400);
    assert.equal(parseDurationValue('120'), 120);
    assert.ok(Number.isNaN(parseDurationValue('soon')));
  });

  it('matches artists, titles, text, regex, and durations', () => {
    assert.deepEqual(selectClause(ENTRIES, 'artist justice').indices, [1, 3]);
    assert.deepEqual(selectClause(ENTRIES, 'artist:justice').indices, [1, 3]);
    assert.deepEqual(selectClause(ENTRIES, 'title remix').indices, [2]);
    assert.deepEqual(selectClause(ENTRIES, 're /justice|impala/i').indices, [
      1, 3, 4,
    ]);
    assert.deepEqual(selectClause(ENTRIES, 'text night').indices, [1]);
    assert.deepEqual(selectClause(ENTRIES, 'duration <5m').indices, [1, 3, 5]);
    assert.deepEqual(selectClause(ENTRIES, 'duration >=300').indices, [2, 4]);
    assert.deepEqual(selectClause(ENTRIES, 'first 2').indices, [1, 2]);
    assert.deepEqual(selectClause(ENTRIES, 'last 2').indices, [4, 5]);
    assert.equal(selectClause(ENTRIES, 'nonsense').error !== null, true);
  });

  it('evaluates add/drop/only expressions', () => {
    assert.deepEqual(evaluateExpression('1-2; 4', ENTRIES).indices, [1, 2, 4]);
    assert.deepEqual(
      evaluateExpression('artist:Justice; -title:Neverender', ENTRIES).indices,
      [1],
    );
    assert.deepEqual(
      evaluateExpression('only artist:Justice', ENTRIES).indices,
      [1, 3],
    );
    assert.equal(evaluateExpression('bogus', ENTRIES).error !== null, true);
    assert.equal(evaluateExpression('', ENTRIES).error !== null, true);
  });

  it('filters entries for the TUI with 0-based indices', () => {
    assert.deepEqual(filterEntryIndexes(ENTRIES, ''), [0, 1, 2, 3, 4]);
    assert.deepEqual(filterEntryIndexes(ENTRIES, 'justice'), [0, 2]);
    assert.deepEqual(filterEntryIndexes(ENTRIES, 'artist:daft'), [1]);
    assert.deepEqual(filterEntryIndexes(ENTRIES, '/love/i'), [3]);
  });

  it('formats entry lines with artist and duration', () => {
    const line = formatEntryLine(ENTRIES[0], 80);
    assert.match(line, /^001\./);
    assert.match(line, /Justice/);
    assert.match(line, /4:37/);
  });
});
