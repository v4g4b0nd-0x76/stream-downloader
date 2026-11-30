import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  inspectSource,
  pickQuality,
  pickFormat,
} from '../engine/source.js';
import { inferMediaExtension } from '../engine/progressive.js';

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080
1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720
720.m3u8
`;

describe('engine source inspection', () => {
  it('inspects an HLS master and exposes variants', async () => {
    const fetchImpl = async (url, init = {}) =>
      new Response(init.method === 'HEAD' ? null : MASTER, {
        status: 200,
        headers: {
          'content-type': 'application/vnd.apple.mpegurl',
          'content-length': String(MASTER.length),
        },
      });

    const source = await inspectSource('https://cdn.test/master.m3u8', {
      fetchImpl,
    });

    assert.equal(source.kind, 'hls');
    assert.equal(source.type, 'master');
    assert.equal(source.qualities.length, 2);
    assert.ok(source.qualities[0].label.startsWith('1080p'));
    assert.equal(source.qualities[0].bandwidth, 5200000);
    assert.ok(source.formats.includes('mp4'));
    assert.ok(source.formats.includes('m4a'));
    assert.ok(pickQuality(source, '1').label.startsWith('1080p'));
    assert.ok(pickQuality(source, '720p').label.startsWith('720p'));
    assert.equal(pickFormat(source, 'm4a'), 'm4a');
  });

  it('inspects a progressive file with an exact size', async () => {
    const fetchImpl = async (_url, init = {}) => {
      if (init.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'content-type': 'video/mp4',
            'content-length': '12345',
          },
        });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    };

    const source = await inspectSource('https://cdn.test/clip.mp4', {
      fetchImpl,
    });

    assert.equal(source.kind, 'progressive');
    assert.equal(source.sizeBytes, 12345);
    assert.deepEqual(source.formats, ['mp4']);
    assert.equal(source.qualities[0].label, 'Original');
  });

  it('infers audio and video containers correctly', () => {
    assert.equal(inferMediaExtension('audio/mp4', 'https://cdn.test/a'), 'm4a');
    assert.equal(inferMediaExtension('video/mp4', 'https://cdn.test/a'), 'mp4');
    assert.equal(inferMediaExtension('audio/mpeg', 'https://cdn.test/a'), 'mp3');
    assert.equal(inferMediaExtension('audio/webm', 'https://cdn.test/a'), 'webm');
    assert.equal(inferMediaExtension('', 'https://cdn.test/clip.webm'), 'webm');
  });

  it('recognizes YouTube videos, lists, and playlists', async () => {
    const noNetwork = async () => {
      throw new Error('network should not be used for YouTube links');
    };

    const video = await inspectSource(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890',
      { fetchImpl: noNetwork },
    );
    assert.equal(video.kind, 'youtube');
    assert.equal(video.hasPlaylist, true);
    assert.equal(video.requiresNative, 'ytdlp');
    assert.ok(video.qualities.some((q) => q.id === '1080p'));

    const list = await inspectSource(
      'https://www.youtube.com/playlist?list=PL1234567890',
      { fetchImpl: noNetwork },
    );
    assert.equal(list.kind, 'youtube-playlist');
    assert.equal(list.playlist, true);
  });

  it('recognizes Spotify sources without requiring native metadata', async () => {
    const fetchImpl = async () => new Response('', { status: 404 });
    const source = await inspectSource(
      'https://open.spotify.com/playlist/37i9dQZF1DX6RSJAsEDz7H',
      { fetchImpl },
    );

    assert.equal(source.kind, 'spotify');
    assert.equal(source.spotifyType, 'playlist');
    assert.equal(source.requiresNative, 'spotdl');
    assert.ok(source.formats.includes('mp3'));
    assert.ok(source.bitrates.some((b) => b.id === '256k'));
  });

  it('resolves a watch page to its freshest signed media URLs', async () => {
    const html = `<html><head><title>Clip.mp4 - Site.com</title></head><body>
      <script>
        var sources = [
          "https://cdn.test/212/63/34/6334885/clip-mp4-480p.mp4?secure=FRESH==,1795769240",
          "https://cdn.test/212/63/34/6334885/clip-mp4-360p.mp4?secure=FRESH==,1795769240"
        ];
      </script></body></html>`;

    const fetchImpl = async (url, init = {}) => {
      if (init.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      if (String(url).startsWith('https://cdn.test/')) {
        return new Response(null, {
          status: 206,
          headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-0/999' },
        });
      }
      return new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };

    const source = await inspectSource(
      'https://www.site.test/videos/Clip/video6334885',
      { fetchImpl },
    );

    assert.equal(source.kind, 'progressive');
    assert.equal(source.pageUrl, 'https://www.site.test/videos/Clip/video6334885');
    assert.equal(source.referer, source.pageUrl);
    assert.equal(source.title, 'Clip');
    assert.equal(source.qualities.length, 2);
    assert.equal(source.qualities[0].label, '480p');
    assert.ok(source.qualities[0].id.includes('clip-mp4-480p.mp4'));
    assert.equal(pickQuality(source, '360p').height, 360);
  });

  it('rejects HTML pages that are not direct media', async () => {
    const fetchImpl = async () =>
      new Response('<html>not media</html>', {
        status: 200,
        headers: { 'content-type': 'text/html', 'content-length': '23' },
      });

    await assert.rejects(
      () => inspectSource('https://site.test/watch', { fetchImpl }),
      /does not look like a direct media stream/i,
    );
  });

  it('resolves known platforms through native metadata', async () => {
    const fetchImpl = async () => {
      throw new Error('platform inspection should use the native bridge');
    };
    const native = {
      metadata: async (payload) => {
        assert.equal(payload.url, 'https://vimeo.com/123');
        return {
          title: 'Vimeo Clip',
          duration: 42,
          thumbnail: 'https://i.example/cover.jpg',
          uploader: 'Creator',
          formats: [
            {
              format_id: 'hls-1080',
              ext: 'mp4',
              vcodec: 'avc1',
              acodec: 'mp4a',
              height: 1080,
              fps: 30,
              tbr: 3000,
            },
            {
              format_id: 'audio-128',
              ext: 'm4a',
              vcodec: 'none',
              acodec: 'mp4a',
              abr: 128,
            },
          ],
        };
      },
    };

    const source = await inspectSource('https://vimeo.com/123', {
      fetchImpl,
      native,
    });

    assert.equal(source.kind, 'platform');
    assert.equal(source.platform, 'vimeo');
    assert.equal(source.platformLabel, 'Vimeo');
    assert.equal(source.title, 'Vimeo Clip');
    assert.equal(source.coverUrl, 'https://i.example/cover.jpg');
    assert.equal(source.requiresNative, 'ytdlp');
    assert.ok(source.formats.includes('mp4'));
    assert.ok(source.qualities.some((q) => q.label.includes('1080p')));
  });

  it('rejects DRM-protected platform links', async () => {
    const fetchImpl = async () => {
      throw new Error('no network');
    };
    await assert.rejects(
      () => inspectSource('https://www.deezer.com/track/1', { fetchImpl }),
      /DRM-protected/i,
    );
  });

  it('falls back to a generic yt-dlp job for unknown HTML pages', async () => {
    const fetchImpl = async (_url, init = {}) => {
      if (init.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('<html><title>Random</title></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };
    const native = {
      metadata: async () => ({
        title: 'Generic Clip',
        duration: 12,
        formats: [
          {
            format_id: '1',
            ext: 'mp4',
            vcodec: 'avc1',
            acodec: 'mp4a',
            height: 720,
          },
        ],
      }),
    };

    const source = await inspectSource('https://unknown.example/watch/1', {
      fetchImpl,
      native,
    });

    assert.equal(source.kind, 'generic');
    assert.equal(source.title, 'Generic Clip');
    assert.equal(source.requiresNative, 'ytdlp');
    assert.equal(source.formats[0], 'mp4');
  });
});
