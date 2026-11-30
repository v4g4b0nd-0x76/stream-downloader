import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import parseBotConfig, { normalizeAllowedUser } from '../bot/config.js';

const TOKEN = '123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ0123456789';

describe('telegram bot config', () => {
  it('reads token, allowed user, and defaults from the environment', () => {
    const config = parseBotConfig([], {
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_ALLOWED_USER: '@Some_User',
    });

    assert.equal(config.token, TOKEN);
    assert.equal(config.allowedUsername, 'Some_User');
    assert.equal(config.allowedUserId, '');
    assert.equal(config.quality, 'best');
    assert.equal(config.format, 'mp4');
    assert.equal(config.maxUploadMb, 50);
    assert.equal(config.pollTimeout, 25);
    assert.equal(config.apiBase, 'https://api.telegram.org');
    assert.equal(config.compress, true);
  });

  it('accepts numeric ids and case-insensitive usernames', () => {
    assert.deepEqual(normalizeAllowedUser('@Owner'), {
      allowedUsername: 'Owner',
      allowedUserId: '',
    });
    assert.deepEqual(normalizeAllowedUser('987654321'), {
      allowedUsername: '',
      allowedUserId: '987654321',
    });
    assert.throws(() => normalizeAllowedUser('@@'), /username|numeric/i);
  });

  it('lets flags override the environment', () => {
    const config = parseBotConfig(
      [
        '--token',
        TOKEN,
        '--user',
        '12345',
        '--quality',
        '720P',
        '--format',
        'MP3',
        '--max-upload-mb',
        '45',
        '--poll-timeout',
        '30',
        '--api-base',
        'http://127.0.0.1:8081/',
        '--no-compress',
      ],
      {},
    );

    assert.equal(config.allowedUserId, '12345');
    assert.equal(config.allowedUsername, '');
    assert.equal(config.quality, '720p');
    assert.equal(config.format, 'mp3');
    assert.equal(config.maxUploadMb, 45);
    assert.equal(config.pollTimeout, 30);
    assert.equal(config.apiBase, 'http://127.0.0.1:8081');
    assert.equal(config.compress, false);
  });

  it('requires a token and an allowed user unless --help is used', () => {
    assert.throws(
      () => parseBotConfig([], { TELEGRAM_ALLOWED_USER: '@owner' }),
      /token is required/i,
    );
    assert.throws(
      () => parseBotConfig([], { TELEGRAM_BOT_TOKEN: TOKEN }),
      /allowed user is required/i,
    );
    const help = parseBotConfig(['--help'], {});
    assert.equal(help.help, true);
    const version = parseBotConfig(['--version'], {});
    assert.equal(version.version, true);
  });

  it('rejects malformed tokens, qualities, formats, and numbers', () => {
    const base = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER: '@owner' };
    assert.throws(
      () => parseBotConfig([], { ...base, TELEGRAM_BOT_TOKEN: 'not-a-token' }),
      /does not look valid/i,
    );
    assert.throws(
      () => parseBotConfig([], { ...base, TELEGRAM_QUALITY: 'ultra' }),
      /Invalid quality/i,
    );
    assert.throws(
      () => parseBotConfig([], { ...base, TELEGRAM_FORMAT: 'exe' }),
      /Invalid format/i,
    );
    assert.throws(
      () => parseBotConfig([], { ...base, TELEGRAM_MAX_UPLOAD_MB: '0' }),
      /Max upload size/i,
    );
    assert.throws(
      () => parseBotConfig(['--bogus'], base),
      /Unknown option/,
    );
    assert.throws(
      () => parseBotConfig(['--user'], base),
      /requires a value/,
    );
    assert.throws(
      () => parseBotConfig(['--api-base', 'not-a-url'], base),
      /Invalid Bot API base/,
    );
  });

  it('reads compression and API base from the environment', () => {
    const base = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER: '@owner' };
    const off = parseBotConfig([], {
      ...base,
      TELEGRAM_COMPRESS: '0',
      TELEGRAM_API_BASE: 'http://localhost:8081',
      TELEGRAM_MAX_UPLOAD_MB: '2000',
    });
    assert.equal(off.compress, false);
    assert.equal(off.apiBase, 'http://localhost:8081');
    assert.equal(off.maxUploadMb, 2000);
  });
});
