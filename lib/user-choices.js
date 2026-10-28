/**
 * Persistence and resolution helpers for user format and quality choices.
 */

export const RECENT_CHOICES_KEY = 'stream_save_recent_choices';

/**
 * @typedef {{
 *   format?: string,
 *   quality?: string,
 * }} ChoiceEntry
 *
 * @typedef {{
 *   lastFormat: string,
 *   lastQuality: string,
 *   byKind: Record<string, ChoiceEntry>,
 *   byUrl: Record<string, ChoiceEntry>,
 * }} RecentPreferences
 */

/**
 * @returns {RecentPreferences}
 */
export function createDefaultChoices() {
  return {
    lastFormat: '',
    lastQuality: '',
    byKind: {},
    byUrl: {},
  };
}

/**
 * Resolves the initial format for a given stream based on user's previous choices and settings.
 *
 * Hierarchy:
 * 1. Choice for this specific stream URL (if present and valid)
 * 2. Choice for this kind of stream (e.g. 'youtube', 'hls')
 * 3. Global lastFormat (if available for this stream)
 * 4. settings.defaultFormat (if available)
 * 5. First available format (fallback)
 *
 * @param {object} params
 * @param {object} params.stream
 * @param {string[]} params.formats
 * @param {RecentPreferences} [params.recentChoices]
 * @param {object} [params.settings]
 * @returns {string}
 */
export function resolveInitialFormat({ stream, formats, recentChoices, settings }) {
  if (!Array.isArray(formats) || formats.length === 0) {
    return 'auto';
  }

  const streamUrl = stream?.url || '';
  const kind = stream?.kind || '';

  const urlChoice = recentChoices?.byUrl?.[streamUrl]?.format;
  if (urlChoice && formats.includes(urlChoice)) {
    return urlChoice;
  }

  const kindChoice = recentChoices?.byKind?.[kind]?.format;
  if (kindChoice && formats.includes(kindChoice)) {
    return kindChoice;
  }

  const globalChoice = recentChoices?.lastFormat;
  if (globalChoice && formats.includes(globalChoice)) {
    return globalChoice;
  }

  const defaultFmt = settings?.defaultFormat;
  if (defaultFmt && formats.includes(defaultFmt)) {
    return defaultFmt;
  }

  return formats[0] || 'auto';
}

/**
 * Resolves the initial quality for a stream given the active format.
 *
 * Hierarchy:
 * 1. Choice for this specific stream URL (if present in availableQualities)
 * 2. Choice for this kind of stream
 * 3. Global lastQuality
 * 4. If audio format: 'best_audio' (if present)
 * 5. If preferHighestQuality is true: 'best' (if present) or first quality option
 *
 * @param {object} params
 * @param {object} params.stream
 * @param {string} params.format
 * @param {Array<{value: string, label: string}>} params.availableQualities
 * @param {RecentPreferences} [params.recentChoices]
 * @param {object} [params.settings]
 * @returns {string}
 */
export function resolveInitialQuality({ stream, format, availableQualities, recentChoices, settings }) {
  if (!Array.isArray(availableQualities) || availableQualities.length === 0) {
    return '';
  }

  const qualityValues = availableQualities.map((q) => q.value);
  const streamUrl = stream?.url || '';
  const kind = stream?.kind || '';
  const isAudio = format === 'mp3' || format === 'm4a';

  const urlChoice = recentChoices?.byUrl?.[streamUrl]?.quality;
  if (urlChoice && qualityValues.includes(urlChoice)) {
    return urlChoice;
  }

  const kindChoice = recentChoices?.byKind?.[kind]?.quality;
  if (kindChoice && qualityValues.includes(kindChoice)) {
    return kindChoice;
  }

  const globalChoice = recentChoices?.lastQuality;
  if (globalChoice && qualityValues.includes(globalChoice)) {
    return globalChoice;
  }

  if (isAudio && qualityValues.includes('best_audio')) {
    return 'best_audio';
  }

  if (!isAudio && settings?.preferHighestQuality !== false && qualityValues.includes('best')) {
    return 'best';
  }

  return availableQualities[0]?.value || '';
}

/**
 * Pure function that returns updated preferences with max 50 URL entries.
 *
 * @param {RecentPreferences} current
 * @param {{ url?: string, kind?: string, format?: string, quality?: string }} update
 * @returns {RecentPreferences}
 */
export function updateRecentChoices(current, { url, kind, format, quality }) {
  const next = {
    lastFormat: format || current?.lastFormat || '',
    lastQuality: quality || current?.lastQuality || '',
    byKind: { ...(current?.byKind || {}) },
    byUrl: { ...(current?.byUrl || {}) },
  };

  if (kind) {
    next.byKind[kind] = {
      format: format || next.byKind[kind]?.format,
      quality: quality || next.byKind[kind]?.quality,
    };
  }

  if (url) {
    next.byUrl[url] = {
      format: format || next.byUrl[url]?.format,
      quality: quality || next.byUrl[url]?.quality,
    };

    const keys = Object.keys(next.byUrl);
    if (keys.length > 50) {
      const oldestKeys = keys.slice(0, keys.length - 50);
      for (const k of oldestKeys) {
        delete next.byUrl[k];
      }
    }
  }

  return next;
}
