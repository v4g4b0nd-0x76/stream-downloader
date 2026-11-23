import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMediaRequest,
  looksLikeHlsBody,
  detectionRank,
  cleanMediaUrl,
  parseYoutubePlaybackUrl,
  extractYoutubeVideoId,
  extractYoutubePlaylistId,
  canonicalYoutubePlaylistUrl,
  cleanYoutubeWatchUrl,
  createYoutubeVariants,
} from '../lib/smart-detect.js';
import { mergeSettings, applyFilenameTemplate } from '../lib/settings.js';

describe('smart detection', () => {
  it('detects classic m3u8 URLs', () => {
    const d = classifyMediaRequest('https://cdn.example/video/index.m3u8');
    assert.equal(d.kind, 'hls');
    assert.equal(d.downloadable, true);
  });

  it('detects HLS by content-type without extension', () => {
    const d = classifyMediaRequest('https://cdn.example/playlist', {
      contentType: 'application/vnd.apple.mpegurl',
    });
    assert.equal(d.kind, 'hls');
  });

  it('detects HLS path heuristics when smart', () => {
    const d = classifyMediaRequest('https://cdn.example/hls/master/stream.m3u8?token=1');
    assert.equal(d.kind, 'hls');
  });

  it('ignores Spotify API/rootlist and JSON API playlist paths', () => {
    assert.equal(
      classifyMediaRequest(
        'https://spclient.wg.spotify.com/playlist/v2/user/example/rootlist?decorate=revision&bustCache=1',
      ),
      null,
    );
    assert.equal(
      classifyMediaRequest('https://api.example.com/v2/playlist/abc'),
      null,
    );

    const heuristic = classifyMediaRequest('https://cdn.example/playlist/abc');
    assert.equal(heuristic.kind, 'hls');
    assert.equal(heuristic.reason, 'playlist-path');
  });

  it('detects progressive mp4 and skips tiny files', () => {
    const big = classifyMediaRequest('https://cdn.example/film.mp4', {
      contentLength: 5_000_000,
    });
    assert.equal(big.kind, 'progressive');

    const tiny = classifyMediaRequest('https://cdn.example/pixel.mp4', {
      contentLength: 1200,
    });
    assert.equal(tiny, null);
  });

  it('detects DASH as non-downloadable', () => {
    const d = classifyMediaRequest('https://cdn.example/manifest.mpd');
    assert.equal(d.kind, 'dash');
    assert.equal(d.downloadable, false);
  });

  it('ignores analytics noise', () => {
    assert.equal(
      classifyMediaRequest('https://www.google-analytics.com/video.mp4'),
      null,
    );
  });

  it('sniffs HLS bodies', () => {
    assert.equal(looksLikeHlsBody('#EXTM3U\n#EXTINF:1,\na.ts\n'), true);
    assert.equal(looksLikeHlsBody('<html></html>'), false);
  });

  it('ranks HLS masters above progressive', () => {
    const hls = detectionRank({ kind: 'hls', confidence: 0.9, parsed: { type: 'master' } });
    const prog = detectionRank({ kind: 'progressive', confidence: 0.9 });
    assert.ok(hls > prog);
  });

  it('detects YouTube video playback streams and cleans range parameters', () => {
    const rawYtUrl =
      'https://rr1---sn-4g5edn6s.googlevideo.com/videoplayback?expire=1234&ei=abcd&ip=1.2.3.4&id=o-123&itag=18&source=youtube&requiressl=yes&mime=video%2Fmp4&clen=15000000&dur=240.5&range=0-1048575&rn=1&rbuf=1000';
    const d = classifyMediaRequest(rawYtUrl);
    assert.equal(d.kind, 'youtube');
    assert.equal(d.downloadable, true);
    assert.match(d.label, /YouTube 360p MP4/i);
    assert.deepEqual(d.availableFormats, ['mp4', 'mp3']);
    assert.ok(d.cleanUrl);
    assert.equal(d.cleanUrl.includes('range='), false);
    assert.equal(d.cleanUrl.includes('rn='), false);
    assert.equal(d.cleanUrl.includes('rbuf='), false);
  });

  it('detects YouTube audio stream with MP3 and M4A formats', () => {
    const audioYtUrl =
      'https://rr2---sn-4g5edn6s.googlevideo.com/videoplayback?expire=1234&ei=abcd&id=o-123&itag=140&source=youtube&mime=audio%2Fmp4&clen=3500000&dur=240.5&range=0-524287&alr=yes';
    const d = classifyMediaRequest(audioYtUrl);
    assert.equal(d.kind, 'youtube');
    assert.equal(d.isAudio, true);
    assert.equal(d.downloadable, true);
    assert.match(d.label, /YouTube 128k AAC Audio/i);
    assert.deepEqual(d.availableFormats, ['mp3', 'm4a']);
    assert.equal(d.cleanUrl.includes('range='), false);
    assert.equal(d.cleanUrl.includes('alr='), false);
  });

  it('cleans alr, range, rn, rbuf parameters from googlevideo URLs', () => {
    const dirty = 'https://rr2.googlevideo.com/videoplayback?expire=123&range=0-100&alr=yes&rn=1&rbuf=500';
    const clean = cleanMediaUrl(dirty);
    assert.equal(clean.includes('range='), false);
    assert.equal(clean.includes('alr='), false);
    assert.equal(clean.includes('rn='), false);
    assert.equal(clean.includes('rbuf='), false);
  });

  it('detects general audio streams', () => {
    const d = classifyMediaRequest('https://cdn.example/podcast/episode.mp3', {
      contentLength: 2_000_000,
      contentType: 'audio/mpeg',
    });
    assert.equal(d.kind, 'audio');
    assert.equal(d.downloadable, true);
    assert.deepEqual(d.availableFormats, ['mp3', 'm4a']);
  });

  it('extracts YouTube video IDs correctly across formats', () => {
    assert.equal(
      extractYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
      'dQw4w9WgXcQ',
    );
    assert.equal(
      extractYoutubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42'),
      'dQw4w9WgXcQ',
    );
    assert.equal(
      extractYoutubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'),
      'dQw4w9WgXcQ',
    );
    assert.equal(
      extractYoutubeVideoId('https://rr2.googlevideo.com/videoplayback?id=o-ABC1234&docid=xyz987'),
      'xyz987',
    );
    assert.equal(
      extractYoutubeVideoId('https://rr2.googlevideo.com/videoplayback?id=o-ABC1234'),
      '',
    );
    assert.equal(extractYoutubeVideoId('https://example.com/other'), '');
  });

  it('extracts and canonicalizes YouTube playlist IDs', () => {
    assert.equal(
      extractYoutubePlaylistId('https://www.youtube.com/playlist?list=PL123456789'),
      'PL123456789',
    );
    assert.equal(
      extractYoutubePlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123456789&index=4'),
      'PL123456789',
    );
    assert.equal(extractYoutubePlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), '');
    assert.equal(extractYoutubePlaylistId('https://example.com/playlist?list=PL123'), '');
    assert.equal(extractYoutubePlaylistId(''), '');

    assert.equal(
      canonicalYoutubePlaylistUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123456789&index=4'),
      'https://www.youtube.com/playlist?list=PL123456789',
    );
    assert.equal(canonicalYoutubePlaylistUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), '');
  });

  it('generates YouTube quality variants for video and audio-only', () => {
    const videoVariants = createYoutubeVariants(false);
    assert.ok(videoVariants.length >= 4);
    assert.ok(videoVariants.some((v) => v.value === '1080p'));
    assert.ok(videoVariants.some((v) => v.value === '720p'));
    assert.ok(videoVariants.some((v) => v.value === 'best_audio'));

    const audioVariants = createYoutubeVariants(true);
    assert.ok(audioVariants.length >= 2);
    assert.ok(audioVariants.every((v) => v.isAudio));
    assert.ok(audioVariants.some((v) => v.value === 'best_audio'));
  });

  it('cleans YouTube playlist/mix parameters when playlist download is false', () => {
    const mixUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&start_radio=1';
    assert.equal(
      cleanYoutubeWatchUrl(mixUrl, false),
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );

    const playlistUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123456789&index=4';
    assert.equal(
      cleanYoutubeWatchUrl(playlistUrl, false),
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );

    // When allowPlaylist is true, keeps original URL
    assert.equal(cleanYoutubeWatchUrl(mixUrl, true), mixUrl);

    // Non-youtube URLs remain unchanged
    const hlsUrl = 'https://example.com/live/master.m3u8?list=test';
    assert.equal(cleanYoutubeWatchUrl(hlsUrl, false), hlsUrl);
  });
});

describe('settings helpers', () => {
  it('clamps concurrency, maxParallelDownloads, and merges proxy and downloadPlaylist', () => {
    const s = mergeSettings({
      concurrency: 99,
      maxParallelDownloads: 20,
      downloadPlaylist: true,
      proxy: { enabled: true, port: 9050 },
    });
    assert.equal(s.concurrency, 16);
    assert.equal(s.maxParallelDownloads, 8);
    assert.equal(s.downloadPlaylist, true);
    assert.equal(s.proxy.enabled, true);
    assert.equal(s.proxy.port, 9050);
    assert.equal(s.proxy.host, '127.0.0.1');

    const def = mergeSettings();
    assert.equal(def.maxParallelDownloads, 2);
    assert.equal(def.downloadPlaylist, false);
  });

  it('applies filename templates', () => {
    const name = applyFilenameTemplate('{title}-{date}.{ext}', {
      title: 'My Cool Video!',
      url: 'https://cdn.example/a.m3u8',
      ext: 'ts',
    });
    assert.match(name, /^My_Cool_Video-\d{4}-\d{2}-\d{2}\.ts$/);
  });
});
