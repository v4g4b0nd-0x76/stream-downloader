import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSpotifyUrl,
  spotifyLabel,
  createSpotifyFormats,
  createSpotifyBitrates,
  spotifyOutputTemplate,
} from '../lib/spotify.js';

describe('Spotify helpers', () => {
  it('parses Spotify web URLs with optional locale prefixes', () => {
    assert.deepEqual(parseSpotifyUrl('https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b'), {
      type: 'track',
      id: '0VjIjW4GlUZAMYd2vXMi3b',
      url: 'https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b',
    });
    assert.deepEqual(
      parseSpotifyUrl('https://open.spotify.com/intl-de/playlist/37i9dQZF1E8UXBoz02kGID?si=abc'),
      {
        type: 'playlist',
        id: '37i9dQZF1E8UXBoz02kGID',
        url: 'https://open.spotify.com/playlist/37i9dQZF1E8UXBoz02kGID',
      },
    );
    assert.equal(parseSpotifyUrl('https://open.spotify.com/artist/1Xyo4u8uXC1ZmMpatF05PJ').type, 'artist');
    assert.equal(parseSpotifyUrl('https://open.spotify.com/album/4yP0hdKOZPNshxUOjY0cZj').type, 'album');
  });

  it('parses spotify: URIs', () => {
    assert.deepEqual(parseSpotifyUrl('spotify:track:0VjIjW4GlUZAMYd2vXMi3b'), {
      type: 'track',
      id: '0VjIjW4GlUZAMYd2vXMi3b',
      url: 'https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b',
    });
  });

  it('rejects non-Spotify and malformed inputs', () => {
    assert.equal(parseSpotifyUrl('https://example.com/track/abc'), null);
    assert.equal(parseSpotifyUrl('https://open.spotify.com/user/someone'), null);
    assert.equal(parseSpotifyUrl(''), null);
    assert.equal(parseSpotifyUrl(null), null);
  });

  it('labels Spotify item types', () => {
    assert.equal(spotifyLabel('track'), 'Track');
    assert.equal(spotifyLabel('album'), 'Album');
    assert.equal(spotifyLabel('playlist'), 'Playlist');
    assert.equal(spotifyLabel('artist'), 'Artist');
    assert.equal(spotifyLabel('other'), 'Music');
  });

  it('creates formats and only offers 256k when cookies are configured', () => {
    assert.deepEqual(createSpotifyFormats(), ['mp3', 'm4a', 'opus', 'flac']);
    const withoutCookies = createSpotifyBitrates('mp3');
    assert.ok(withoutCookies.some((item) => item.value === '128k'));
    assert.equal(withoutCookies.some((item) => item.value === '256k'), false);
    const withCookies = createSpotifyBitrates('mp3', true);
    assert.ok(withCookies.some((item) => item.value === '128k'));
    assert.ok(withCookies.some((item) => item.value === '256k'));
    assert.deepEqual(createSpotifyBitrates('flac'), [{ value: 'auto', label: 'Lossless' }]);
  });

  it('uses title + track position for playlists', () => {
    assert.equal(spotifyOutputTemplate('playlist'), '{title} [{list-position}].{output-ext}');
    assert.equal(spotifyOutputTemplate('album'), '{artists} - {title}.{output-ext}');
    assert.equal(spotifyOutputTemplate(), '{artists} - {title}.{output-ext}');
  });
});
