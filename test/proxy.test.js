import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatProxyUrl } from '../lib/proxy.js';

describe('proxy URL helper', () => {
  it('returns empty when disabled or invalid', () => {
    assert.equal(formatProxyUrl(null), '');
    assert.equal(formatProxyUrl({ enabled: false, host: '127.0.0.1', port: 1080 }), '');
    assert.equal(formatProxyUrl({ enabled: true, host: '', port: 1080 }), '');
    assert.equal(formatProxyUrl({ enabled: true, host: '127.0.0.1', port: 0 }), '');
  });

  it('builds socks5 and http URLs with credentials', () => {
    assert.equal(
      formatProxyUrl({ enabled: true, scheme: 'socks5', host: '127.0.0.1', port: 1080 }),
      'socks5://127.0.0.1:1080',
    );
    assert.equal(
      formatProxyUrl({
        enabled: true,
        scheme: 'http',
        host: 'proxy.test',
        port: 8080,
        username: 'user@x',
        password: 'p:ss',
      }),
      'http://user%40x:p%3Ass@proxy.test:8080',
    );
  });
});
