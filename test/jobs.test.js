import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedError } from '../cli/jobs.js';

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
