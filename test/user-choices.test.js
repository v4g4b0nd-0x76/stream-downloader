import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultChoices,
  resolveInitialFormat,
  resolveInitialQuality,
  updateRecentChoices,
} from '../lib/user-choices.js';

describe('user choices helper', () => {
  it('creates default empty choices', () => {
    const choices = createDefaultChoices();
    assert.equal(choices.lastFormat, '');
    assert.equal(choices.lastQuality, '');
    assert.deepEqual(choices.byKind, {});
    assert.deepEqual(choices.byUrl, {});
  });

  it('resolves format: prefers byUrl > byKind > lastFormat > defaultFormat > fallback', () => {
    const stream = { url: 'https://example.com/video1', kind: 'youtube' };
    const formats = ['mp4', 'mp3'];

    // 1. Fallback when no choices
    assert.equal(resolveInitialFormat({ stream, formats }), 'mp4');

    // 2. Settings default format
    assert.equal(
      resolveInitialFormat({
        stream,
        formats,
        settings: { defaultFormat: 'mp3' },
      }),
      'mp3',
    );

    // 3. Global lastFormat overrides settings
    assert.equal(
      resolveInitialFormat({
        stream,
        formats,
        recentChoices: { lastFormat: 'mp4', byKind: {}, byUrl: {} },
        settings: { defaultFormat: 'mp3' },
      }),
      'mp4',
    );

    // 4. byKind overrides global lastFormat
    assert.equal(
      resolveInitialFormat({
        stream,
        formats,
        recentChoices: {
          lastFormat: 'mp4',
          byKind: { youtube: { format: 'mp3' } },
          byUrl: {},
        },
      }),
      'mp3',
    );

    // 5. byUrl overrides byKind
    assert.equal(
      resolveInitialFormat({
        stream,
        formats,
        recentChoices: {
          lastFormat: 'mp4',
          byKind: { youtube: { format: 'mp3' } },
          byUrl: { 'https://example.com/video1': { format: 'mp4' } },
        },
      }),
      'mp4',
    );
  });

  it('ignores remembered formats if not supported by current stream', () => {
    const stream = { url: 'https://example.com/stream.m3u8', kind: 'hls' };
    const formats = ['ts']; // Only MPEG-TS supported
    const recentChoices = {
      lastFormat: 'mp3',
      byKind: { hls: { format: 'mp4' } },
      byUrl: {},
    };

    assert.equal(resolveInitialFormat({ stream, formats, recentChoices }), 'ts');
  });

  it('resolves quality: inherits byKind / lastQuality when available', () => {
    const stream = { url: 'https://youtube.com/watch?v=abc', kind: 'youtube' };
    const videoQualities = [
      { value: 'best', label: 'Best' },
      { value: '1080p', label: '1080p' },
      { value: '720p', label: '720p' },
    ];
    const audioQualities = [
      { value: 'best_audio', label: 'Best Audio' },
      { value: '320k', label: '320k' },
    ];

    // For video format, with preferHighestQuality: true
    assert.equal(
      resolveInitialQuality({
        stream,
        format: 'mp4',
        availableQualities: videoQualities,
        settings: { preferHighestQuality: true },
      }),
      'best',
    );

    // For audio format, automatically picks best_audio
    assert.equal(
      resolveInitialQuality({
        stream,
        format: 'mp3',
        availableQualities: audioQualities,
      }),
      'best_audio',
    );

    // If user previously chose 1080p for youtube, new youtube video gets 1080p
    assert.equal(
      resolveInitialQuality({
        stream: { url: 'https://youtube.com/watch?v=different', kind: 'youtube' },
        format: 'mp4',
        availableQualities: videoQualities,
        recentChoices: {
          byKind: { youtube: { quality: '1080p' } },
        },
      }),
      '1080p',
    );
  });

  it('updateRecentChoices updates state and caps byUrl at 50', () => {
    let choices = createDefaultChoices();

    choices = updateRecentChoices(choices, {
      url: 'https://youtube.com/watch?v=1',
      kind: 'youtube',
      format: 'mp3',
      quality: 'best_audio',
    });

    assert.equal(choices.lastFormat, 'mp3');
    assert.equal(choices.lastQuality, 'best_audio');
    assert.deepEqual(choices.byKind.youtube, { format: 'mp3', quality: 'best_audio' });
    assert.deepEqual(choices.byUrl['https://youtube.com/watch?v=1'], {
      format: 'mp3',
      quality: 'best_audio',
    });

    // Add 55 more URLs to test capping
    for (let i = 2; i <= 60; i++) {
      choices = updateRecentChoices(choices, {
        url: `https://youtube.com/watch?v=${i}`,
        kind: 'youtube',
        format: 'mp3',
      });
    }

    const urlKeys = Object.keys(choices.byUrl);
    assert.equal(urlKeys.length, 50);
    // Oldest url (v=1) was pruned
    assert.equal(choices.byUrl['https://youtube.com/watch?v=1'], undefined);
    // Recent url exists
    assert.ok(choices.byUrl['https://youtube.com/watch?v=60']);
  });
});
