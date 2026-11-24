/**
 * @typedef {{ start: number, end: number, title: string }} Chapter
 */

/**
 * Convert a timestamp like "0:00" or "1:02:03" to seconds.
 * @param {string} value
 * @returns {number | null}
 */
export function parseChapterClock(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  return hours * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

/**
 * Sort, deduplicate, and add end times to chapter starts.
 * @param {{ start: number, title: string }[]} items
 * @param {number} duration
 * @returns {Chapter[]}
 */
export function finalizeChapters(items, duration = 0) {
  const sorted = [...items].sort((a, b) => a.start - b.start);
  const unique = [];
  const seen = new Set();
  for (const item of sorted) {
    if (!item.title || !Number.isFinite(item.start) || item.start < 0) continue;
    if (seen.has(item.start)) continue;
    seen.add(item.start);
    unique.push(item);
  }
  if (unique.length < 2) return [];
  return unique.map((item, index) => {
    const next = unique[index + 1];
    const end =
      next && next.start > item.start
        ? next.start
        : Number.isFinite(duration) && duration > item.start
          ? Math.round(duration)
          : 0;
    return { start: item.start, end, title: item.title };
  });
}

/**
 * Parse timestamped chapter lines from a YouTube description.
 * Example: "0:00 Intro" or "1:02:03 - Finale".
 * @param {string} text
 * @param {number} duration
 * @returns {Chapter[]}
 */
export function parseChapterDescription(text, duration = 0) {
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
