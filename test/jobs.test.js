import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isBlockedError,
  openProgressiveResolved,
  sourceRefererHeaders,
  buildBackgroundArgs,
} from '../cli/jobs.js';

test('isBlockedError detects region and rights-holder blocks', () => {
  assert.equal(
    isBlockedError(
      'ERROR: [youtube] abc: Video unavailable. It contains claimed content from SME and WMG, one or more of whom have blocked it.',
    ),
    true,
  );
  assert.equal(
    isBlockedError(
      'This video is blocked in your region by the rights holder. Use a proxy/VPN...',
    ),
    true,
  );
  assert.equal(isBlockedError('ERROR: Requested format is not available'), false);
  assert.equal(isBlockedError('Download cancelled'), false);
  assert.equal(isBlockedError(''), false);
  assert.equal(isBlockedError(undefined), false);
});

test('sourceRefererHeaders follows the page but never overrides --referer', () => {
  assert.deepEqual(sourceRefererHeaders({ pageUrl: 'https://site.test/v/1' }), {
    Referer: 'https://site.test/v/1',
  });
  assert.deepEqual(
    sourceRefererHeaders({ referer: 'https://site.test/v/1', pageUrl: 'x' }),
    { Referer: 'https://site.test/v/1' },
  );
  assert.equal(
    sourceRefererHeaders({ pageUrl: 'https://site.test/v/1' }, { Referer: 'https://other.test/' }),
    null,
  );
  assert.equal(sourceRefererHeaders({}), null);
});

test('buildBackgroundArgs renders a non-interactive worker command', () => {
  const args = buildBackgroundArgs({
    source: {
      pageUrl: 'https://site.test/v/1',
      url: 'https://cdn.test/v/1/clip-480p.mp4?secure=STALE',
      referer: 'https://site.test/v/1',
    },
    choice: { format: 'mp4', quality: { label: '480p' } },
    outPath: '/tmp/clip-480p.mp4',
    headers: { Referer: 'https://site.test/v/1' },
  });

  const flagValue = (flag) => args[args.indexOf(flag) + 1];

  assert.ok(args.includes('--cli'));
  assert.ok(!args.includes('--tui'));
  assert.ok(args.includes('--yes'));
  assert.ok(args.includes('--no-background'));
  // The page is passed so the worker mints a fresh signed URL.
  assert.equal(flagValue('--out'), '/tmp/clip-480p.mp4');
  assert.equal(flagValue('--format'), 'mp4');
  assert.equal(flagValue('--quality'), '480p');
  assert.equal(flagValue('--referer'), 'https://site.test/v/1');
  assert.equal(args.filter((arg) => !arg.startsWith('--')).includes('https://site.test/v/1'), true);
  assert.ok(!args.some((arg) => arg.includes('STALE')));
});

test('buildBackgroundArgs omits non-specific quality labels', () => {
  const args = buildBackgroundArgs({
    source: { url: 'https://cdn.test/clip.mp4' },
    choice: { quality: { label: 'Original' } },
  });
  assert.ok(!args.includes('--quality'));
  assert.ok(!args.includes('--out'));
});

test('re-resolves an expired signed media URL once on HTTP 403', async () => {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith('https://site.test/')) {
      return new Response(
        '<script>var u = "https://cdn.test/v/1/clip-480p.mp4?secure=FRESH==,1795769240";</script>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }
    if (String(url).includes('STALE')) {
      return new Response('', { status: 403 });
    }
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': '3' },
    });
  };

  const stale = {
    kind: 'progressive',
    url: 'https://cdn.test/v/1/clip-480p.mp4?secure=STALE==,1',
    pageUrl: 'https://site.test/v/1',
    referer: 'https://site.test/v/1',
    qualities: [
      {
        id: 'https://cdn.test/v/1/clip-480p.mp4?secure=STALE==,1',
        height: 480,
        label: '480p',
      },
    ],
  };

  const result = await openProgressiveResolved(stale, stale.qualities[0], {
    fetchImpl: fetcher,
  });

  assert.ok(calls.some((url) => url === 'https://site.test/v/1'));
  assert.ok(result.opened.url.includes('FRESH'));
  assert.equal(result.opened.sizeBytes, 3);
  assert.equal(result.source.referer, 'https://site.test/v/1');
});

