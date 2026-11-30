import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseArgs } from '../cli/args.js';

describe('CLI arguments', () => {
  it('parses a full direct-download command', () => {
    const opts = parseArgs([
      'https://cdn.test/master.m3u8',
      '--quality',
      '720p',
      '--format',
      'mp4',
      '--out',
      './movie.mp4',
      '--referer',
      'https://site.test/',
      '--concurrency',
      '8',
      '--retries',
      '5',
      '--yes',
    ]);

    assert.equal(opts.url, 'https://cdn.test/master.m3u8');
    assert.equal(opts.quality, '720p');
    assert.equal(opts.format, 'mp4');
    assert.equal(opts.out, './movie.mp4');
    assert.equal(opts.referer, 'https://site.test/');
    assert.equal(opts.concurrency, 8);
    assert.equal(opts.retries, 5);
    assert.equal(opts.yes, true);
    assert.equal(opts.interactive, false);
  });

  it('supports inline values and native options', () => {
    const opts = parseArgs([
      'https://open.spotify.com/playlist/abc',
      '--quality=1080p',
      '--format=mp3',
      '--bitrate=256k',
      '--cookies',
      './cookies.txt',
      '--user-auth',
      '--out-dir',
      './music',
      '--proxy',
      'socks5://127.0.0.1:1080',
      '--no-tui',
    ]);

    assert.equal(opts.quality, '1080p');
    assert.equal(opts.format, 'mp3');
    assert.equal(opts.bitrate, '256k');
    assert.equal(opts.cookies, './cookies.txt');
    assert.equal(opts.userAuth, true);
    assert.equal(opts.outDir, './music');
    assert.equal(opts.proxy, 'socks5://127.0.0.1:1080');
    assert.equal(opts.interactive, false);
  });

  it('tracks --playlist and --no-playlist explicitly', () => {
    assert.equal(parseArgs(['https://youtu.be/x', '--playlist']).playlist, true);
    assert.equal(
      parseArgs(['https://youtu.be/x', '--no-playlist']).playlist,
      false,
    );
    assert.equal(parseArgs(['https://youtu.be/x']).playlist, null);
  });

  it('parses the Telegram handoff and rejects a download conflict', () => {
    const opts = parseArgs([
      'https://www.youtube.com/watch?v=abc',
      '--telegram',
      '--list',
    ]);
    assert.equal(opts.telegram, true);
    assert.equal(opts.list, true);
    assert.equal(opts.download, false);
    assert.throws(
      () =>
        parseArgs([
          'https://www.youtube.com/watch?v=abc',
          '--telegram',
          '--download',
        ]),
      /either --download or --telegram/,
    );
  });

  it('parses chapter downloads and rejects conflicting modes', () => {
    const all = parseArgs([
      'https://www.youtube.com/watch?v=abc',
      '--chapters',
      '--yes',
    ]);
    assert.equal(all.chapters, true);
    assert.equal(all.chapter, '');
    assert.equal(all.yes, true);

    const one = parseArgs([
      'https://www.youtube.com/watch?v=abc',
      '--chapter',
      '3',
    ]);
    assert.equal(one.chapter, '3');

    assert.throws(
      () =>
        parseArgs([
          'https://www.youtube.com/watch?v=abc',
          '--chapters',
          '--chapter',
          '2',
        ]),
      /either --chapters or --chapter/,
    );
    assert.throws(
      () =>
        parseArgs([
          'https://www.youtube.com/watch?v=abc',
          '--telegram',
          '--chapters',
        ]),
      /either --telegram or chapter downloads/,
    );
  });

  it('rejects unknown options and missing values', () => {
    assert.throws(() => parseArgs(['https://x.test', '--bogus']), /Unknown option/);
    assert.throws(() => parseArgs(['https://x.test', '--quality']), /requires a value/);
    assert.throws(
      () => parseArgs(['https://x.test', '--concurrency', '0']),
      /positive number/,
    );
  });

  it('selects between the classic CLI and the full-screen TUI', () => {
    assert.equal(parseArgs(['https://x.test', '--cli']).cli, true);
    assert.equal(parseArgs(['https://x.test', '--tui']).cli, false);
    assert.equal(parseArgs(['https://x.test']).cli, false);
    assert.equal(parseArgs(['https://x.test', '--no-tui']).interactive, false);
    assert.throws(
      () => parseArgs(['https://x.test', '--cli', '--tui']),
      /either --cli or --tui/,
    );
    assert.throws(
      () => parseArgs(['https://x.test', '--cli', '--no-tui']),
      /either --cli or --no-tui/,
    );
    assert.throws(
      () => parseArgs(['https://x.test', '--tui', '--no-tui']),
      /either --tui or --no-tui/,
    );
  });

  it('parses queue and scheduling flags', () => {
    const opts = parseArgs([
      '--queue',
      '~/nightly.txt',
      '--start-at',
      '22:30',
      '--end-at',
      '+2h',
      '--jobs',
      '3',
      '--out-dir',
      '~/Downloads',
      '--yes',
    ]);
    assert.equal(opts.queue, '~/nightly.txt');
    assert.equal(opts.startAt, '22:30');
    assert.equal(opts.endAt, '+2h');
    assert.equal(opts.jobs, 3);
    assert.equal(opts.outDir, '~/Downloads');
  });

  it('treats multiple URLs as a queue', () => {
    const opts = parseArgs(['https://a.test/1', 'https://a.test/2', '--yes']);
    assert.equal(opts.urls.length, 2);
    assert.equal(opts.url, 'https://a.test/1');
  });

  it('tracks --background and --no-background explicitly', () => {
    assert.equal(parseArgs(['https://x.test']).background, null);
    assert.equal(parseArgs(['https://x.test', '--background']).background, true);
    assert.equal(
      parseArgs(['https://x.test', '--no-background']).background,
      false,
    );
    assert.throws(
      () =>
        parseArgs([
          'https://a.test/1',
          'https://a.test/2',
          '--background',
        ]),
      /--background applies to a single download/,
    );
  });

  it('parses playlist track selection flags', () => {
    const opts = parseArgs([
      'https://music.youtube.com/watch?v=x&list=RDx',
      '--tracks',
      'artist:Justice;1-3',
      '--track-limit',
      '100',
    ]);
    assert.equal(opts.tracks, 'artist:Justice;1-3');
    assert.equal(opts.trackLimit, 100);
    assert.equal(
      parseArgs(['https://youtu.be/x', '--select-tracks']).selectTracks,
      true,
    );
    assert.equal(
      parseArgs(['https://youtu.be/x', '--list-tracks']).listTracks,
      true,
    );

    assert.throws(
      () =>
        parseArgs([
          'https://youtu.be/x',
          '--tracks',
          '1',
          '--list-tracks',
        ]),
      /either --tracks or --list-tracks/,
    );
    assert.throws(
      () =>
        parseArgs([
          'https://youtu.be/x',
          '--tracks',
          '1',
          '--select-tracks',
        ]),
      /either --tracks or --select-tracks/,
    );
    assert.throws(
      () =>
        parseArgs([
          'https://youtu.be/x',
          '--tracks',
          '1',
          '--no-playlist',
        ]),
      /need playlist mode/,
    );
    assert.throws(
      () =>
        parseArgs([
          'https://youtu.be/x',
          '--chapters',
          '--tracks',
          '1',
        ]),
      /Chapter downloads cannot/,
    );
    assert.throws(
      () =>
        parseArgs([
          'https://a.test/1',
          'https://a.test/2',
          '--select-tracks',
        ]),
      /interactive single-download/,
    );
    assert.throws(
      () =>
        parseArgs(['https://a.test/1', 'https://a.test/2', '--list-tracks']),
      /single URL/,
    );
  });

  it('rejects queue combinations that do not apply', () => {
    assert.throws(
      () => parseArgs(['https://a.test/1', 'https://a.test/2', '--telegram']),
      /--telegram cannot be combined with a queue/,
    );
    assert.throws(
      () => parseArgs(['--queue', 'q.txt', '--chapters']),
      /Chapter options cannot be combined with a queue/,
    );
    assert.throws(
      () => parseArgs(['https://a.test/1', 'https://a.test/2', '--list']),
      /--list applies to a single URL/,
    );
    assert.throws(
      () => parseArgs(['--queue', 'q.txt', '--out', 'movie.mp4']),
      /queues use per-item directories/,
    );
    assert.equal(parseArgs(['https://a.test/1', '--jobs', '99']).jobs, 8);
    assert.throws(
      () => parseArgs(['https://a.test/1', '--jobs', '0']),
      /--jobs must be a positive number/,
    );
    assert.throws(
      () => parseArgs(['https://a.test/1', '--jobs', 'zero']),
      /--jobs must be a positive number/,
    );
  });
});

it('parses browser cookie and player client passthroughs', () => {
  const opts = parseArgs([
    'https://x.test',
    '--cookies-from-browser',
    'firefox',
    '--player-client',
    'web_safari,tv',
  ]);
  assert.equal(opts.cookiesFromBrowser, 'firefox');
  assert.equal(opts.playerClient, 'web_safari,tv');
});
