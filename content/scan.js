/**
 * Content-script DOM / performance scanner for smart video detection.
 * Runs in the page tab and reports candidate media URLs to the background.
 */

(function scanPageMedia() {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime?.sendMessage) return;

  /** @type {Set<string>} */
  const seen = new Set();
  let lastReportedVideoId = '';
  let lastReportedPlaylistId = '';
  let lastReportedChapters = '';
  let lastReportedSpotify = '';
  let lastReportedSpotifyNow = '';

  function checkYouTubePage() {
    if (!location.hostname.includes('youtube.com')) return;
    let videoId = '';
    try {
      const u = new URL(location.href);
      if (u.pathname === '/watch') {
        videoId = u.searchParams.get('v') || '';
      } else if (u.pathname.startsWith('/shorts/')) {
        videoId = u.pathname.split('/')[2] || '';
      }
    } catch {
      // ignore
    }
    if (!videoId) return;

    const title = (
      document.querySelector('h1.ytd-watch-metadata')?.textContent?.trim() ||
      document.title?.replace(/ - YouTube$/i, '') ||
      document.title ||
      'YouTube Video'
    ).trim();

    if (videoId !== lastReportedVideoId) {
      lastReportedVideoId = videoId;
      api.runtime
        .sendMessage({
          type: 'youtubeVideoDetected',
          videoId,
          title,
          pageUrl: location.href,
        })
        .catch(() => {});
    }
  }

  function checkYouTubePlaylistPage() {
    if (!location.hostname.includes('youtube.com')) return;
    let playlistId = '';
    try {
      const u = new URL(location.href);
      playlistId = u.searchParams.get('list') || '';
    } catch {
      // ignore
    }
    if (!playlistId || playlistId === lastReportedPlaylistId) return;
    lastReportedPlaylistId = playlistId;

    const title = (
      document.querySelector('ytd-playlist-header-renderer h1')?.textContent?.trim() ||
      document.querySelector('ytd-playlist-header-renderer #title')?.textContent?.trim() ||
      document.querySelector('h1.ytd-playlist-header-renderer')?.textContent?.trim() ||
      document.querySelector('ytd-watch-metadata h1')?.textContent?.trim() ||
      document.title?.replace(/ - YouTube$/i, '') ||
      'YouTube Playlist'
    ).trim();

    const itemCount =
      document.querySelectorAll('ytd-playlist-video-renderer').length ||
      document.querySelectorAll('ytd-playlist-panel-video-renderer').length ||
      0;

    api.runtime
      .sendMessage({
        type: 'youtubePlaylistDetected',
        playlistId,
        title,
        itemCount: itemCount || undefined,
        pageUrl: location.href,
        playlistUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
      })
      .catch(() => {});
  }

  function parseChapterClock(value) {
    const text = String(value || '').trim();
    const match = text.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
    if (!match) {
      const seconds = Number(text);
      return Number.isFinite(seconds) ? seconds : null;
    }
    const hours = match[1] ? Number(match[1]) : 0;
    return hours * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }

  function finalizeChapters(items, duration) {
    const sorted = items
      .filter((item) => Number.isFinite(item.start) && item.title)
      .sort((a, b) => a.start - b.start);
    const unique = [];
    const seenStarts = new Set();
    for (const item of sorted) {
      if (seenStarts.has(item.start)) continue;
      seenStarts.add(item.start);
      unique.push(item);
    }
    if (unique.length < 2) return [];
    return unique.map((item, index) => ({
      start: item.start,
      title: item.title,
      end:
        unique[index + 1]?.start ||
        (Number.isFinite(duration) && duration > item.start ? Math.round(duration) : 0),
    }));
  }

  function parseDescriptionChapters(text, duration) {
    const items = [];
    const lineRe =
      /^\s*(?:[•*\-–—]\s*)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*(?:[-–—:]\s*)?(.+?)\s*$/;
    for (const raw of String(text || '').split(/\r?\n/)) {
      const match = raw.match(lineRe);
      if (!match) continue;
      const start =
        (match[1] ? Number(match[1]) : 0) * 3600 +
        Number(match[2]) * 60 +
        Number(match[3]);
      const title = match[4].replace(/^[-–—:]\s*/, '').trim();
      if (!title || title.length > 200) continue;
      if (Number.isFinite(duration) && duration > 0 && start >= duration - 1) continue;
      items.push({ start, title });
    }
    return finalizeChapters(items, duration);
  }

  function parseDomChapters(duration) {
    const items = [];
    document.querySelectorAll('ytd-macro-markers-list-item-renderer').forEach((el) => {
      let start = parseChapterClock(el.querySelector('#time')?.textContent || '');
      if (start == null) {
        const href = el.querySelector('a[href*="t="]')?.getAttribute('href') || '';
        const match = href.match(/[?&]t=(\d+)/);
        if (match) start = Number(match[1]);
      }
      const title = (
        el.querySelector('#title')?.textContent?.trim() ||
        el.querySelector('#details')?.textContent?.trim() ||
        ''
      )
        .replace(/^[\d:\s•*\-–—]+/, '')
        .trim();
      if (start == null || !title) return;
      items.push({ start, title });
    });
    return finalizeChapters(items, duration);
  }

  function checkYouTubeChapters() {
    if (!location.hostname.includes('youtube.com')) return;
    let videoId = '';
    try {
      const u = new URL(location.href);
      if (u.pathname === '/watch') videoId = u.searchParams.get('v') || '';
    } catch {
      // ignore
    }
    if (!videoId) return;

    const rawDuration = Number(document.querySelector('video')?.duration);
    const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
    const descriptionEl =
      document.querySelector('#description-inline-expander') ||
      document.querySelector('#description');
    const description = descriptionEl?.innerText || descriptionEl?.textContent || '';
    let chapters = parseDescriptionChapters(description, duration);
    if (chapters.length < 2) chapters = parseDomChapters(duration);
    if (chapters.length < 2) return;

    const signature = `${videoId}:${chapters
      .map((c) => `${c.start}-${c.end}:${c.title}`)
      .join('|')}`;
    if (signature === lastReportedChapters) return;
    lastReportedChapters = signature;

    const title = (
      document.querySelector('h1.ytd-watch-metadata')?.textContent?.trim() ||
      document.title?.replace(/ - YouTube$/i, '') ||
      'YouTube video'
    ).trim();

    api.runtime
      .sendMessage({
        type: 'youtubeChaptersDetected',
        videoId,
        title,
        pageUrl: location.href,
        chapters: chapters.slice(0, 100),
      })
      .catch(() => {});
  }

  function checkSpotifyPage() {
    const host = location.hostname.toLowerCase();
    if (!(host === 'spotify.com' || host.endsWith('.spotify.com'))) return;
    const match = location.pathname.match(/\/(track|album|playlist|artist)\/([A-Za-z0-9]+)/);
    if (!match) return;
    const spotifyType = match[1];
    const spotifyId = match[2];

    const meta = (selector) =>
      document.querySelector(selector)?.getAttribute('content')?.trim() || '';

    const title = (
      meta('meta[property="og:title"]') ||
      document.title?.replace(/\s*\|\s*Spotify$/i, '').trim() ||
      `Spotify ${spotifyType}`
    ).trim();

    const coverUrl =
      meta('meta[property="og:image"]') ||
      meta('meta[name="twitter:image"]') ||
      document.querySelector('img[data-testid="cover-art-image"]')?.src ||
      '';

    const description =
      meta('meta[property="og:description"]') ||
      meta('meta[name="description"]') ||
      '';

    const signature = `${spotifyType}:${spotifyId}:${title}:${coverUrl}:${description}`;
    if (signature === lastReportedSpotify) return;
    lastReportedSpotify = signature;

    api.runtime
      .sendMessage({
        type: 'spotifyMediaDetected',
        spotifyType,
        spotifyId,
        url: `https://open.spotify.com/${spotifyType}/${spotifyId}`,
        pageUrl: location.href,
        title,
        coverUrl,
        description,
      })
      .catch(() => {});
  }

  function checkSpotifyNowPlaying() {
    const host = location.hostname.toLowerCase();
    if (!(host === 'spotify.com' || host.endsWith('.spotify.com'))) return;

    const widget =
      document.querySelector('[data-testid="now-playing-widget"]') ||
      document.querySelector('[data-testid="now-playing-bar"]');
    if (!widget) return;

    const link =
      widget.querySelector('a[data-testid="context-item-link"][href*="/track/"]') ||
      widget.querySelector('a[href*="/track/"]');
    if (!link) return;

    const href = link.getAttribute('href') || link.href || '';
    const match = href.match(/\/track\/([A-Za-z0-9]+)/);
    if (!match) return;

    const spotifyId = match[1];
    const title =
      widget.querySelector('[data-testid="context-item-info-title"]')?.textContent?.trim() ||
      link.textContent?.trim() ||
      '';
    const artist =
      widget.querySelector('[data-testid="context-item-info-artist"]')?.textContent?.trim() ||
      widget.querySelector('[data-testid="context-item-info-subtitles"]')?.textContent?.trim() ||
      '';
    const coverUrl =
      widget.querySelector('img[data-testid="cover-art-image"]')?.src ||
      widget.querySelector('img')?.src ||
      '';

    const signature = `now:${spotifyId}:${title}:${artist}:${coverUrl}`;
    if (signature === lastReportedSpotifyNow) return;
    lastReportedSpotifyNow = signature;

    api.runtime
      .sendMessage({
        type: 'spotifyMediaDetected',
        spotifyType: 'track',
        spotifyId,
        url: `https://open.spotify.com/track/${spotifyId}`,
        pageUrl: location.href,
        title: title || 'Spotify Track',
        coverUrl,
        description: artist,
        nowPlaying: true,
      })
      .catch(() => {});
  }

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
        if (/\.(m3u8|mpd|mp4|webm|mov|m4s|ts|mp3|m4a|aac|opus)(?:$|[?#])/i.test(name)) {
          urls.push(name);
        }
        if (/\/(playlist|manifest|hls|dash)\b/i.test(name) || /googlevideo\.com\/videoplayback/i.test(name)) {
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

    checkYouTubePage();
    checkYouTubePlaylistPage();
    checkYouTubeChapters();
    checkSpotifyPage();
    checkSpotifyNowPlaying();

    if (fresh.length) {
      const pageTitle = (
        document.querySelector('h1.ytd-watch-metadata')?.textContent?.trim() ||
        document.title?.replace(/ - YouTube$/i, '') ||
        document.title ||
        ''
      ).trim();
      api.runtime
        .sendMessage({
          type: 'domMediaFound',
          urls: fresh,
          pageTitle,
          pageUrl: location.href,
        })
        .catch(() => {});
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
