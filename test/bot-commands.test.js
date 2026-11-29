import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  extractUrls,
  formatProgress,
  helpText,
  isAllowedUser,
  isValidFormat,
  isValidQuality,
  parseCommand,
  setStateFormat,
  setStateQuality,
} from '../bot/commands.js';

describe('telegram bot commands', () => {
  it('parses plain and addressed commands', () => {
    assert.deepEqual(parseCommand('/quality 720p'), {
      name: 'quality',
      arg: '720p',
    });
    assert.deepEqual(parseCommand('/format@MyBot mp3'), {
      name: 'format',
      arg: 'mp3',
    });
    assert.deepEqual(parseCommand('/HELP'), { name: 'help', arg: '' });
    assert.equal(parseCommand('https://example.test/a.m3u8'), null);
    assert.equal(parseCommand(''), null);
  });

  it('authorizes only the configured username or id', () => {
    const config = { allowedUsername: 'Owner', allowedUserId: '' };
    assert.equal(isAllowedUser({ id: 1, username: 'owner' }, config), true);
    assert.equal(isAllowedUser({ id: 1, username: 'other' }, config), false);
    assert.equal(isAllowedUser(null, config), false);

    const byId = { allowedUsername: '', allowedUserId: '42' };
    assert.equal(isAllowedUser({ id: '42', username: 'x' }, byId), true);
    assert.equal(isAllowedUser({ id: 43, username: 'x' }, byId), false);
  });

  it('extracts links and trims trailing punctuation', () => {
    assert.deepEqual(
      extractUrls(
        'try https://a.test/v.mp4, and (https://b.test/x.m3u8). https://a.test/v.mp4',
      ),
      ['https://a.test/v.mp4', 'https://b.test/x.m3u8'],
    );
    assert.deepEqual(extractUrls('no links here'), []);
  });

  it('validates and stores quality and format', () => {
    assert.equal(isValidQuality('720p'), true);
    assert.equal(isValidQuality('best'), true);
    assert.equal(isValidQuality('ultra'), false);
    assert.equal(isValidFormat('mp3'), true);
    assert.equal(isValidFormat('exe'), false);

    const state = { quality: 'best', format: 'mp4' };
    assert.equal(setStateQuality(state, '480P'), '480p');
    assert.equal(state.quality, '480p');
    assert.equal(setStateFormat(state, 'MP3'), 'mp3');
    assert.equal(state.format, 'mp3');
    assert.throws(() => setStateQuality(state, 'max'), /quality/i);
    assert.throws(() => setStateFormat(state, 'avi'), /format/i);
  });

  it('shows the commands and current defaults', () => {
    const text = helpText({ quality: '720p', format: 'mp3' });
    assert.match(text, /\/quality/);
    assert.match(text, /\/format/);
    assert.match(text, /\/version/);
    assert.match(text, /quality 720p/);
    assert.match(text, /format mp3/);
  });

  it('renders progress with size and speed', () => {
    const text = formatProgress({
      percent: 42.4,
      loaded: 1024 * 1024,
      total: 4 * 1024 * 1024,
      speedBps: 512 * 1024,
    });
    assert.match(text, /42%/);
    assert.match(text, /1\.0 MB\/4\.0 MB/);
    assert.match(text, /KB\/s/);
  });
});
