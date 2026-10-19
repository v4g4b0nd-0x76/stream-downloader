/**
 * Cross-browser API polyfill.
 * Prefer the WebExtensions `browser` namespace (Firefox / polyfilled Chrome);
 * fall back to `chrome` when `browser` is unavailable.
 */
export const browser = globalThis.browser ?? globalThis.chrome ?? null;

export default browser;
