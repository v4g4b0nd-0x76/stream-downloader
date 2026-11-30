import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  matchPlatform,
  formatsFromMetadata,
  qualitiesFromMetadata,
  qualitiesForFormat,
  searchTargets,
  isAudioFormat,
  defaultFormatFor,
} from '../lib/platforms.js';

describe('platform registry', () => {
  it('matches hosts across video, music, social, and adult categories', () => {
    assert.equal(matchPlatform('https://vimeo.com/123').id, 'vimeo');
    assert.equal(matchPlatform('https://www.tiktok.com/@x/video/1').id, 'tiktok');
    assert.equal(matchPlatform('https://open.spotify.com/track/x').id, 'spotify');
    assert.equal(matchPlatform('https://www.youtube.com/watch?v=x').id, 'youtube');
    assert.equal(matchPlatform('https://www.pornhub.com/view_video.php?viewkey=x').id, 'pornhub');
    assert.equal(matchPlatform('https://example.com/watch/1'), null);
    assert.equal(matchPlatform('not a url'), null);
  });

  it('marks DRM streaming services as not downloadable', () => {
    assert.equal(matchPlatform('https://www.deezer.com/track/1').downloadable, false);
    assert.equal(matchPlatform('https://tidal.com/track/1').downloadable, false);
    assert.equal(matchPlatform('https://vimeo.com/1').downloadable, true);
  });

  it('derives real containers and quality menus from yt-dlp metadata', () => {
    const raw = [
      {
        format_id: '137',
        ext: 'mp4',
        vcodec: 'avc1',
        acodec: 'none',
        height: 1080,
        fps: 30,
        tbr: 4000,
        filesize: 1000,
      },
      {
        format_id: '22',
        ext: 'mp4',
        vcodec: 'avc1',
        acodec: 'mp4a',
        height: 720,
        fps: 30,
        tbr: 1500,
      },
      {
        format_id: '140',
        ext: 'm4a',
        vcodec: 'none',
        acodec: 'mp4a',
        abr: 128,
        tbr: 128,
      },
      {
        format_id: '251',
        ext: 'webm',
        vcodec: 'none',
        acodec: 'opus',
        abr: 160,
      },
    ];

    assert.deepEqual(formatsFromMetadata(raw), ['mp4', 'webm', 'm4a', 'mp3']);
    const { video, audio } = qualitiesFromMetadata(raw);
    assert.equal(video[0].id, 'best');
    assert.ok(video.some((item) => item.id === '137+bestaudio/best'));
    assert.ok(video.some((item) => item.id === '22'));
    assert.ok(audio.some((item) => item.id === '140'));
    assert.ok(audio.some((item) => item.id === '251'));

    const source = {
      qualitiesByFormat: { mp4: video, m4a: audio },
      qualities: video,
    };
    assert.equal(qualitiesForFormat(source, 'm4a'), audio);
    assert.equal(qualitiesForFormat(source, 'mp4'), video);
  });

  it('uses music defaults and knows which formats are audio', () => {
    const music = matchPlatform('https://soundcloud.com/artist/track');
    assert.equal(defaultFormatFor(music, ['mp3', 'm4a']), 'mp3');
    assert.equal(isAudioFormat('mp3'), true);
    assert.equal(isAudioFormat('m4a'), true);
    assert.equal(isAudioFormat('mp4'), false);
  });

  it('gates adult search providers behind an explicit opt-in', () => {
    const safe = searchTargets('lofi', { limit: 5 });
    assert.ok(safe.some((target) => target.id === 'youtube'));
    assert.ok(safe.some((target) => target.id === 'soundcloud'));
    assert.ok(!safe.some((target) => target.id === 'pornhub'));
    assert.ok(
      safe.find((target) => target.id === 'youtube').url.startsWith('ytsearch5:'),
    );

    const unlocked = searchTargets('lofi', { limit: 5, includeAdult: true });
    assert.ok(unlocked.some((target) => target.id === 'pornhub'));
    assert.ok(unlocked.some((target) => target.id === 'xvideos'));
  });
});
