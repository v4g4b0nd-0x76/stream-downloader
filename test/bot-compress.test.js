import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  heightForBitrate,
  parseDurationText,
  planAudioBitrate,
  planVideoBitrate,
} from '../bot/compress.js';

const LIMIT = 50 * 1024 * 1024;

describe('compression planning', () => {
  it('parses ffmpeg duration output', () => {
    assert.equal(
      parseDurationText('  Duration: 01:02:03.45, start: 0.000000'),
      3723.45,
    );
    assert.equal(parseDurationText('no duration here'), 0);
  });

  it('fits a one-hour audio track under the limit', () => {
    const kbps = planAudioBitrate(3600, LIMIT);
    const bytes = ((kbps * 1000) / 8) * 3600;
    assert.ok(kbps >= 96, `expected decent quality, got ${kbps}k`);
    assert.ok(bytes <= LIMIT, `${bytes} > ${LIMIT}`);
  });

  it('lowers the audio bitrate for longer tracks', () => {
    const oneHour = planAudioBitrate(3600, LIMIT);
    const twoHours = planAudioBitrate(7200, LIMIT);
    const tenHours = planAudioBitrate(36000, LIMIT);
    assert.ok(twoHours < oneHour);
    assert.ok(tenHours < twoHours);
    assert.ok(tenHours >= 32);
  });

  it('keeps video plus audio inside the size budget', () => {
    for (const duration of [60, 600, 1800, 3600, 7200]) {
      const { videoKbps, audioKbps } = planVideoBitrate(duration, LIMIT);
      const bytes = ((videoKbps + audioKbps) * 1000 * duration) / 8;
      assert.ok(
        bytes <= LIMIT,
        `${duration}s plan is ${bytes} bytes (${videoKbps}k + ${audioKbps}k)`,
      );
    }
  });

  it('picks a height that matches the video bitrate', () => {
    assert.equal(heightForBitrate(1500), 720);
    assert.equal(heightForBitrate(600), 480);
    assert.equal(heightForBitrate(300), 360);
    assert.equal(heightForBitrate(100), 240);
    assert.equal(heightForBitrate(20), 240);
  });
});
