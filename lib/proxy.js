/**
 * Cross-browser SOCKS/HTTP proxy control.
 *
 * Chromium: chrome.proxy.settings (browser-wide while enabled)
 * Firefox:  browser.proxy.onRequest listener
 */

import { browser } from './browser.js';

/** @type {((details: any) => any) | null} */
let firefoxListener = null;

/** @type {((details: any) => any) | null} */
let authListener = null;

/**
 * @param {import('./settings.js').Settings['proxy']} proxy
 */
function parseBypassList(proxy) {
  return String(proxy.bypassList || '')
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Build a proxy URL for native helpers (yt-dlp / spotDL), including credentials.
 * @param {import('./settings.js').Settings['proxy']} proxy
 * @returns {string}
 */
export function formatProxyUrl(proxy) {
  if (!proxy?.enabled) return '';
  const host = String(proxy.host || '').trim();
  const port = Number(proxy.port);
  if (!host || !Number.isFinite(port) || port < 1 || port > 65535) return '';
  const scheme = proxy.scheme || 'socks5';
  const user = proxy.username ? encodeURIComponent(proxy.username) : '';
  const pass = proxy.password ? encodeURIComponent(proxy.password) : '';
  const auth = user ? `${user}${pass ? `:${pass}` : ''}@` : '';
  return `${scheme}://${auth}${host}:${port}`;
}

/**
 * Apply or clear proxy based on settings.proxy.
 * @param {import('./settings.js').Settings['proxy']} proxy
 * @returns {Promise<{ ok: boolean, mode: string, warning?: string, error?: string }>}
 */
export async function applyProxySettings(proxy) {
  await clearProxySettings();

  if (!proxy?.enabled) {
    return { ok: true, mode: 'direct' };
  }

  const host = String(proxy.host || '').trim();
  const port = Number(proxy.port);
  if (!host || !Number.isFinite(port) || port < 1 || port > 65535) {
    return { ok: false, mode: 'error', error: 'Invalid proxy host or port' };
  }

  const scheme = proxy.scheme || 'socks5';
  const bypassList = parseBypassList(proxy);

  // Chromium path
  if (browser?.proxy?.settings?.set) {
    try {
      /** @type {any} */
      const config = {
        mode: 'fixed_servers',
        rules: {
          singleProxy: { scheme, host, port },
          bypassList,
        },
      };
      await promisify(browser.proxy.settings.set)({ value: config, scope: 'regular' });
      attachAuthListener(proxy);
      return {
        ok: true,
        mode: 'chromium-fixed',
        warning:
          'SOCKS/HTTP proxy is applied to browser traffic while enabled. Disable it when finished.',
      };
    } catch (err) {
      return {
        ok: false,
        mode: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // Firefox path (proxy.onRequest)
  if (browser?.proxy?.onRequest?.addListener) {
    try {
      firefoxListener = () => {
        /** @type {any} */
        const info = {
          type: scheme.startsWith('socks') ? scheme.replace('socks', 'socks') : scheme,
          host,
          port,
          failoverTimeout: 5,
        };
        // Firefox uses type: "socks" | "socks4" | "http" | "https"
        if (scheme === 'socks5') info.type = 'socks';
        else if (scheme === 'socks4') info.type = 'socks4';
        else info.type = scheme;
        if (proxy.proxyDns && (scheme === 'socks5' || scheme === 'socks')) {
          info.proxyDNS = true;
        }
        if (proxy.username) {
          info.username = proxy.username;
          info.password = proxy.password || '';
        }
        return info;
      };
      browser.proxy.onRequest.addListener(firefoxListener, { urls: ['<all_urls>'] });
      return {
        ok: true,
        mode: 'firefox-onRequest',
        warning: 'Proxy applies to requests handled by this extension profile.',
      };
    } catch (err) {
      firefoxListener = null;
      return {
        ok: false,
        mode: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: false,
    mode: 'unsupported',
    error: 'Proxy API is not available in this browser',
  };
}

/**
 * Restore direct / system proxy and detach listeners.
 */
export async function clearProxySettings() {
  detachAuthListener();

  if (firefoxListener && browser?.proxy?.onRequest?.removeListener) {
    try {
      browser.proxy.onRequest.removeListener(firefoxListener);
    } catch {
      // ignore
    }
    firefoxListener = null;
  }

  if (browser?.proxy?.settings?.set) {
    try {
      await promisify(browser.proxy.settings.clear)({ scope: 'regular' });
    } catch {
      try {
        await promisify(browser.proxy.settings.set)({
          value: { mode: 'system' },
          scope: 'regular',
        });
      } catch {
        // ignore
      }
    }
  }
}

/**
 * @param {import('./settings.js').Settings['proxy']} proxy
 */
function attachAuthListener(proxy) {
  detachAuthListener();
  if (!proxy.username) return;
  if (!browser?.webRequest?.onAuthRequired?.addListener) return;

  authListener = (details) => {
    if (!details.isProxy) return {};
    return {
      authCredentials: {
        username: proxy.username,
        password: proxy.password || '',
      },
    };
  };

  try {
    // MV3 Chromium wants extraOptions asyncBlocking or blocking depending on browser
    const extra =
      browser.webRequest.onAuthRequired.addListener.length >= 3
        ? ['blocking']
        : undefined;
    if (extra) {
      browser.webRequest.onAuthRequired.addListener(authListener, { urls: ['<all_urls>'] }, extra);
    } else {
      browser.webRequest.onAuthRequired.addListener(authListener, { urls: ['<all_urls>'] });
    }
  } catch {
    // Firefox may not need this when credentials are in onRequest result
    authListener = null;
  }
}

function detachAuthListener() {
  if (authListener && browser?.webRequest?.onAuthRequired?.removeListener) {
    try {
      browser.webRequest.onAuthRequired.removeListener(authListener);
    } catch {
      // ignore
    }
  }
  authListener = null;
}

/**
 * @param {Function} fn
 * @returns {(...args: any[]) => Promise<any>}
 */
function promisify(fn) {
  return (...args) =>
    new Promise((resolve, reject) => {
      try {
        const result = fn(...args, (res) => {
          const err = browser?.runtime?.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else resolve(res);
        });
        // If the API already returns a Promise (Firefox), use it
        if (result && typeof result.then === 'function') {
          result.then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
}

export default { applyProxySettings, clearProxySettings, formatProxyUrl };
