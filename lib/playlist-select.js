/**
 * Playlist/mix track selection helpers shared by the CLI and TUI.
 *
 * Selector syntax (CLI `--tracks`, interactive prompts, TUI filters):
 *   1-5,8          numbers and ranges (1-based)
 *   first 10       first N entries
 *   last 10        last N entries
 *   all            every entry
 *   artist <text>  uploader/channel contains text
 *   title <text>   title contains text
 *   text <text>    title or uploader contains text
 *   re <pattern>   regex on "title uploader" (also /pattern/flags)
 *   duration <5m   duration comparison: <, <=, >, >=, = (5m, 90s, 1h30m)
 * Expressions join clauses with ";". Prefix a clause with "-" to remove its
 * matches, or "only" to replace the current selection.
 */

/**
 * @param {string} value
 * @returns {number} seconds, NaN when invalid
 */
export function parseDurationValue(value) {
  const text = String(value || '').trim().toLowerCase();
  if (!text) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  const match = text.match(/^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/);
  if (!match || (!match[1] && !match[2] && !match[3])) return NaN;
  return (
    Number(match[1] || 0) * 3600 +
    Number(match[2] || 0) * 60 +
    Number(match[3] || 0)
  );
}

/**
 * @param {string} text
 * @param {number} max
 * @returns {number[]|null} 1-based indices, null when the syntax is invalid
 */
export function parseIndexList(text, max) {
  const tokens = String(text || '')
    .split(/[,\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (!tokens.length) return [];
  const found = new Set();
  for (const token of tokens) {
    const match = token.match(/^(\d+)(?:-(\d+))?$/);
    if (!match) return null;
    let start = Number(match[1]);
    let end = match[2] ? Number(match[2]) : start;
    if (start > end) [start, end] = [end, start];
    for (let index = start; index <= end; index += 1) {
      if (index >= 1 && index <= max) found.add(index);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * @param {number[]} indices 1-based
 * @returns {string} compact "1-3,5,9-10"
 */
export function buildPlaylistItems(indices = []) {
  const sorted = [
    ...new Set(indices.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
  ].sort((a, b) => a - b);
  const parts = [];
  let start = null;
  let previous = null;
  for (const index of sorted) {
    if (start === null) {
      start = index;
      previous = index;
      continue;
    }
    if (index === previous + 1) {
      previous = index;
      continue;
    }
    parts.push(start === previous ? String(start) : `${start}-${previous}`);
    start = index;
    previous = index;
  }
  if (start !== null) {
    parts.push(start === previous ? String(start) : `${start}-${previous}`);
  }
  return parts.join(',');
}

/**
 * @param {object} entry
 * @returns {string}
 */
export function entryUploader(entry) {
  return String(
    entry?.uploader || entry?.channel || entry?.artist || '',
  ).trim();
}

/**
 * @param {object} entry
 * @returns {string}
 */
export function entryText(entry) {
  return `${entry?.title || ''} ${entryUploader(entry)}`.trim();
}

/**
 * @param {object[]} entries
 * @param {string} clause
 * @returns {{ indices: number[], error: string|null }}
 */
export function selectClause(entries, clause) {
  const text = String(clause || '').trim();
  if (!text) return { indices: [], error: null };
  const lower = text.toLowerCase();

  if (lower === 'all') {
    return { indices: entries.map((_, index) => index + 1), error: null };
  }
  if (lower === 'none') return { indices: [], error: null };
  if (lower === 'invert') {
    return { indices: entries.map((_, index) => index + 1), error: null };
  }

  const first = text.match(/^(?:first)\s*:?\s*(\d+)$/i);
  if (first) {
    const count = Number(first[1]);
    return {
      indices: entries.slice(0, count).map((_, index) => index + 1),
      error: null,
    };
  }
  const last = text.match(/^(?:last)\s*:?\s*(\d+)$/i);
  if (last) {
    const count = Number(last[1]);
    const start = Math.max(0, entries.length - count);
    return {
      indices: entries.slice(start).map((_, index) => start + index + 1),
      error: null,
    };
  }

  const field = text.match(
    /^(artist|title|text|re|regex)\s*(?::\s*|\s+)([\s\S]*)$/i,
  );
  if (field) {
    const kind = field[1].toLowerCase();
    const needle = field[2].trim();
    if (!needle) return { indices: [], error: `${kind} needs text` };

    if (kind === 're' || kind === 'regex') {
      let pattern = needle;
      let flags = 'i';
      const literal = needle.match(/^\/([\s\S]+)\/([a-z]*)$/i);
      if (literal) {
        pattern = literal[1];
        flags = literal[2] || 'i';
        if (!flags.includes('i')) flags += 'i';
      }
      let regex;
      try {
        regex = new RegExp(pattern, flags);
      } catch (err) {
        return { indices: [], error: `bad regex: ${err.message}` };
      }
      return {
        indices: entries
          .map((entry, index) => (regex.test(entryText(entry)) ? index + 1 : 0))
          .filter(Boolean),
        error: null,
      };
    }

    const haystack = (entry) =>
      kind === 'artist'
        ? entryUploader(entry)
        : kind === 'title'
          ? String(entry?.title || '')
          : entryText(entry);
    const lowered = needle.toLowerCase();
    return {
      indices: entries
        .map((entry, index) =>
          haystack(entry).toLowerCase().includes(lowered) ? index + 1 : 0,
        )
        .filter(Boolean),
      error: null,
    };
  }

  const duration = text.match(
    /^duration\s*(<=|>=|<|>|=)\s*([\w.]+)$/i,
  );
  if (duration) {
    const seconds = parseDurationValue(duration[2]);
    if (!Number.isFinite(seconds)) {
      return { indices: [], error: `bad duration "${duration[2]}"` };
    }
    const op = duration[1];
    return {
      indices: entries
        .map((entry, index) => {
          const value = Number(entry?.duration) || 0;
          const hit =
            op === '<'
              ? value < seconds
              : op === '<='
                ? value <= seconds
                : op === '>'
                  ? value > seconds
                  : op === '>='
                    ? value >= seconds
                    : Math.abs(value - seconds) < 1;
          return hit ? index + 1 : 0;
        })
        .filter(Boolean),
      error: null,
    };
  }

  if (/^\d/.test(text) || text.includes(',')) {
    const indices = parseIndexList(text, entries.length);
    return indices
      ? { indices, error: null }
      : { indices: [], error: `bad number list "${text}"` };
  }

  return { indices: [], error: `unknown selector "${text}"` };
}

/**
 * Evaluate a full expression with add/drop/only clauses.
 *
 * @param {string} expression
 * @param {object[]} entries
 * @returns {{ indices: number[], error: string|null, clauses: object[] }}
 */
export function evaluateExpression(expression, entries) {
  const clauses = String(expression || '')
    .split(/[;\n]+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
  if (!clauses.length) {
    return { indices: [], error: 'No track selector was provided', clauses: [] };
  }

  let selected = new Set();
  const report = [];
  for (const raw of clauses) {
    let mode = 'add';
    let body = raw;
    if (/^only\s+/i.test(raw)) {
      mode = 'only';
      body = raw.replace(/^only\s+/i, '');
    } else if (raw.startsWith('-')) {
      mode = 'drop';
      body = raw.slice(1).trim();
    }

    const result = selectClause(entries, body);
    if (result.error) {
      return { indices: [], error: result.error, clauses: report };
    }
    const indices = result.indices;
    if (mode === 'only') selected = new Set(indices);
    else if (mode === 'drop') indices.forEach((index) => selected.delete(index));
    else indices.forEach((index) => selected.add(index));
    report.push({ clause: body, mode, count: indices.length });
  }

  return {
    indices: [...selected].sort((a, b) => a - b),
    error: null,
    clauses: report,
  };
}

/**
 * Filter entries for the TUI (0-based indices).
 *
 * @param {object[]} entries
 * @param {string} filter
 * @returns {number[]} 0-based
 */
export function filterEntryIndexes(entries, filter) {
  const text = String(filter || '').trim();
  if (!text) return entries.map((_, index) => index);
  const literal = text.match(/^\/([\s\S]+)\/([a-z]*)$/i);
  if (literal) {
    try {
      const flags = literal[2] || 'i';
      const regex = new RegExp(literal[1], flags.includes('i') ? flags : `${flags}i`);
      return entries
        .map((entry, index) => (regex.test(entryText(entry)) ? index : -1))
        .filter((index) => index >= 0);
    } catch {
      // fall through to substring matching
    }
  }
  const result = selectClause(entries, text);
  if (result.error) {
    const lowered = text.toLowerCase();
    return entries
      .map((entry, index) =>
        entryText(entry).toLowerCase().includes(lowered) ? index : -1,
      )
      .filter((index) => index >= 0);
  }
  return result.indices.map((index) => index - 1);
}

/**
 * @param {object} entry
 * @param {number} [width]
 * @returns {string}
 */
export function formatEntryLine(entry, width = 96) {
  const seconds = Number(entry?.duration) || 0;
  const duration = seconds
    ? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`
    : '';
  const uploader = entryUploader(entry);
  let title = String(entry?.title || '');
  const suffix = [
    uploader ? `— ${uploader}` : '',
    duration ? `(${duration})` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const room = Math.max(10, width - 6 - suffix.length);
  if (title.length > room) title = `${title.slice(0, room - 1)}…`;
  return `${String(entry?.index || 0).padStart(3, '0')}. ${title}${suffix ? ` ${suffix}` : ''}`;
}

export default {
  parseDurationValue,
  parseIndexList,
  buildPlaylistItems,
  entryUploader,
  entryText,
  selectClause,
  evaluateExpression,
  filterEntryIndexes,
  formatEntryLine,
};
