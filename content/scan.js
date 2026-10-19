/**
 * Content-script DOM / performance scanner for smart video detection.
 * Runs in the page tab and reports candidate media URLs to the background.
 */

(function scanPageMedia() {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime?.sendMessage) return;

  /** @type {Set<string>} */
  const seen = new Set();

  function collect() {
    /** @type {string[]} */
    const urls = [];

    document.querySelectorAll('video').forEach((video) => {
      if (video.currentSrc) urls.push(video.currentSrc);
      if (video.src) urls.push(video.src);
      video.querySelectorAll('source[src]').forEach((s) => {
        if (s.src) urls.push(s.src);
      });
    });

    document.querySelectorAll('source[src], a[href*=".m3u8"], a[href*=".mp4"], a[href*=".webm"]').forEach((el) => {
      const href = el.href || el.getAttribute('src');
      if (href) urls.push(href);
    });

    try {
      const entries = performance.getEntriesByType('resource');
      for (const entry of entries) {
        const name = entry.name || '';
        if (/\.(m3u8|mpd|mp4|webm|mov|m4s|ts)(?:$|[?#])/i.test(name)) {
          urls.push(name);
        }
        if (/\/(playlist|manifest|hls|dash)\b/i.test(name)) {
          urls.push(name);
        }
      }
    } catch {
      // ignore
    }

    // HLS.js / video.js often stash URLs on elements
    document.querySelectorAll('[data-src], [data-hls], [data-playlist]').forEach((el) => {
      for (const attr of ['data-src', 'data-hls', 'data-playlist']) {
        const v = el.getAttribute(attr);
        if (v && /^https?:/i.test(v)) urls.push(v);
      }
    });

    const fresh = [];
    for (const u of urls) {
      if (!u || seen.has(u)) continue;
      if (!/^https?:/i.test(u) && !u.startsWith('blob:')) continue;
      // Skip blob URLs — not fetchable as playlists from background meaningfully for HLS
      if (u.startsWith('blob:')) continue;
      seen.add(u);
      fresh.push(u);
    }

    if (fresh.length) {
      api.runtime.sendMessage({ type: 'domMediaFound', urls: fresh }).catch(() => {});
    }
  }

  collect();

  const mo = new MutationObserver(() => {
    collect();
  });
  mo.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['src', 'href', 'data-src', 'data-hls', 'data-playlist'],
  });

  // Periodic performance scan (players load late)
  let ticks = 0;
  const timer = setInterval(() => {
    collect();
    ticks += 1;
    if (ticks >= 20) clearInterval(timer);
  }, 1500);
})();
