import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canHandoffSource,
  canShareToTelegram,
  telegramDeepLink,
} from '../lib/telegram.js';

describe('telegram handoff', () => {
  it('builds an encoded bot deep link with a prefilled draft', () => {
    assert.equal(
      telegramDeepLink('https://www.youtube.com/watch?v=abc&t=1'),
      'https://t.me/MegaSaverBot?text=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabc%26t%3D1',
    );
  });

  it('accepts a custom bot username and strips the @ prefix', () => {
    assert.equal(
      telegramDeepLink('https://example.com/video', '@MyBot'),
      'https://t.me/MyBot?text=https%3A%2F%2Fexample.com%2Fvideo',
    );
    assert.equal(telegramDeepLink('not a url'), '');
  });

  it('only offers the handoff for page URLs and non-Spotify sources', () => {
    assert.equal(
      canShareToTelegram({ kind: 'youtube', pageUrl: 'https://www.youtube.com/watch?v=abc' }),
      true,
    );
    assert.equal(
      canShareToTelegram({ kind: 'hls', pageUrl: 'https://example.com/watch' }),
      true,
    );
    assert.equal(
      canShareToTelegram({ kind: 'spotify', pageUrl: 'https://open.spotify.com/track/abc' }),
      false,
    );
    assert.equal(canShareToTelegram({ kind: 'youtube', pageUrl: '' }), false);
  });

  it('only hands engine YouTube page sources to the bot', () => {
    assert.equal(canHandoffSource({ kind: 'youtube' }), true);
    assert.equal(canHandoffSource({ kind: 'youtube-playlist' }), true);
    assert.equal(canHandoffSource({ kind: 'hls' }), false);
    assert.equal(canHandoffSource({ kind: 'spotify' }), false);
    assert.equal(canHandoffSource(null), false);
  });
});
