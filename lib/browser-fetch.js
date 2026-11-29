/**
 * Browser-like HTTP defaults for server-side media requests.
 *
 * Several video CDNs reject Node/undici user agents or hotlink-check the
 * Referer, even when the same URL works in a browser.
 */

export const BROWSER_HEADERS = Object.freeze({
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
});

/**
 * Wrap fetch with browser defaults. Explicit per-request headers still win.
 *
 * @param {Record<string,string>} [headers]
 * @param {typeof fetch} [fetchImpl]
 * @returns {typeof fetch}
 */
export function makeBrowserFetch(headers = {}, fetchImpl = fetch) {
  const defaults = { ...BROWSER_HEADERS, ...(headers || {}) };
  return (input, init = {}) =>
    fetchImpl(input, {
      ...init,
      headers: { ...defaults, ...(init.headers || {}) },
    });
}

export default { BROWSER_HEADERS, makeBrowserFetch };
