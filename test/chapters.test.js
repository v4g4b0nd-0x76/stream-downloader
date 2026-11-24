import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseChapterClock, parseChapterDescription } from '../lib/chapters.js';

describe('chapter parsing', () => {
  it('parses clock timestamps', () => {
    assert.equal(parseChapterClock('0:00'), 0);
    assert.equal(parseChapterClock('1:23'), 83);
    assert.equal(parseChapterClock('1:02:03'), 3723);
    assert.equal(parseChapterClock('nope'), null);
  });

  it('parses timestamped description lines and fills end times', () => {
    const chapters = parseChapterDescription(
      [
        'Chapters:',
        '0:00 Intro',
        '0:42 - First verse',
        '• 1:35 Chorus',
        '',
        '3:20 Finale',
      ].join('\n'),
      240,
    );

    assert.equal(chapters.length, 4);
    assert.deepEqual(chapters[0], { start: 0, end: 42, title: 'Intro' });
    assert.equal(chapters[1].title, 'First verse');
    assert.equal(chapters[2].start, 95);
    assert.equal(chapters[3].start, 200);
    assert.equal(chapters[3].end, 240);
  });

  it('requires at least two timestamped lines', () => {
    assert.deepEqual(parseChapterDescription('0:00 Only one', 120), []);
    assert.deepEqual(parseChapterDescription('No timestamps here', 120), []);
  });
});
