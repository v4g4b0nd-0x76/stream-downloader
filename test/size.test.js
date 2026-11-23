import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseHumanDuration,
  estimateHlsBytes,
  spotifyBitrateKbps,
  estimateSpotifyBytes,
} from '../lib/size.js';

describe('size estimation helpers', () => {
  it('parses Spotify-style and clock durations', () => {
    assert.equal(parseHumanDuration('Playlist · 42 tracks · 2 hr 38 min'), 9480);
    assert.equal(parseHumanDuration('158 min'), 9480);
    assert.equal(parseHumanDuration('3:52'), 232);
    assert.equal(parseHumanDuration('1:02:03'), 3723);
    assert.equal(parseHumanDuration('42 tracks'), 0);
    assert.equal(parseHumanDuration(''), 0);
  });

  it('estimates HLS bytes from bandwidth and duration', () => {
    assert.equal(estimateHlsBytes(5_200_000, 7440), 4_836_000_000);
    assert.equal(estimateHlsBytes(0, 7440), 0);
    assert.equal(estimateHlsBytes(5_200_000, 0), 0);
  });

  it('estimates Spotify bytes from bitrate and duration', () => {
    assert.equal(spotifyBitrateKbps('128k'), 128);
    assert.equal(spotifyBitrateKbps('256k'), 256);
    assert.equal(spotifyBitrateKbps('auto'), 128);
    assert.equal(estimateSpotifyBytes(9480, '128k'), 151_680_000);
    assert.equal(estimateSpotifyBytes(9480, '256k'), 303_360_000);
    assert.equal(estimateSpotifyBytes(0, '128k'), 0);
  });
});
