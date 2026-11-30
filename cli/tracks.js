/**
 * Playlist/mix track selection for the classic CLI.
 */

import {
  buildPlaylistItems,
  evaluateExpression,
  formatEntryLine,
  selectClause,
} from '../lib/playlist-select.js';
import { isPlaylistSource, listPlaylist } from '../engine/playlist.js';
import { paint } from './tui.js';
import { truncate } from './screen.js';

/**
 * @returns {number}
 */
function columns() {
  return Math.max(60, process.stderr.columns || 100);
}

/**
 * @param {object[]} entries
 * @param {number[]|null} indices 1-based filter
 * @param {number} limit
 */
function printPreview(entries, indices, limit) {
  const rows = indices
    ? indices.map((index) => entries[index - 1]).filter(Boolean)
    : entries;
  for (const entry of rows.slice(0, limit)) {
    process.stderr.write(
      `  ${paint('dim', formatEntryLine(entry, columns() - 2))}\n`,
    );
  }
  if (rows.length > limit) {
    process.stderr.write(`  ${paint('dim', `… ${rows.length - limit} more`)}\n`);
  }
}

/**
 * Print every entry (used by --list-tracks) to stdout.
 *
 * @param {{ title: string, total: number, truncated: boolean, entries: object[] }} playlist
 */
export function printTrackList(playlist) {
  const entries = playlist.entries || [];
  process.stdout.write(
    `${playlist.title || 'Playlist'} · ${playlist.total || entries.length} tracks\n`,
  );
  for (const entry of entries) {
    process.stdout.write(`${formatEntryLine(entry, 160)}\n`);
  }
  if (playlist.truncated) {
    process.stderr.write(
      `${paint('amber', '!')} listing stopped at ${entries.length} of ${playlist.total} tracks; raise --track-limit to see more\n`,
    );
  }
}

/**
 * Interactive selector. Returns 1-based indices, or null when cancelled.
 *
 * @param {{ title: string, total: number, truncated: boolean, entries: object[] }} playlist
 * @param {object} prompter
 * @returns {Promise<number[]|null>}
 */
export async function promptTrackSelection(playlist, prompter) {
  const entries = playlist.entries || [];
  if (!entries.length) throw new Error('This playlist/mix has no tracks.');
  const selected = new Set();
  const total = playlist.total || entries.length;

  process.stderr.write(
    `\n  ${paint('amber', '■')} ${truncate(playlist.title || 'Playlist', 62)} · ${total} tracks\n`,
  );
  process.stderr.write(
    `  ${paint('dim', '1-5,8 · artist <text> · title <text> · re <pattern> · duration <5m')}\n`,
  );
  process.stderr.write(
    `  ${paint('dim', 'first 10 · last 10 · all · none · invert · drop <sel> · only <sel> · list [sel] · done')}\n`,
  );
  printPreview(entries, null, Math.min(8, entries.length));

  for (;;) {
    const raw = String(
      await prompter.ask(`tracks (${selected.size}/${entries.length})`),
    ).trim();
    if (!raw || /^(done|go|download|ok)$/i.test(raw)) {
      if (!selected.size) {
        process.stderr.write(
          `  ${paint('amber', '!')} select at least one track, or type "all"\n`,
        );
        continue;
      }
      break;
    }
    if (/^(cancel|quit|abort)$/i.test(raw)) return null;

    if (/^all$/i.test(raw)) {
      entries.forEach((_, index) => selected.add(index + 1));
      process.stderr.write(
        `  ${paint('green', '+')} all ${entries.length} tracks selected\n`,
      );
      continue;
    }
    if (/^(none|clear)$/i.test(raw)) {
      selected.clear();
      process.stderr.write(`  ${paint('dim', 'selection cleared')}\n`);
      continue;
    }
    if (/^invert$/i.test(raw)) {
      for (let index = 1; index <= entries.length; index += 1) {
        if (selected.has(index)) selected.delete(index);
        else selected.add(index);
      }
      process.stderr.write(
        `  ${paint('green', '±')} inverted · ${selected.size}/${entries.length}\n`,
      );
      continue;
    }
    if (/^list\b/i.test(raw)) {
      const clause = raw.replace(/^list\s*/i, '').trim();
      if (!clause) {
        printPreview(entries, null, 20);
        continue;
      }
      const result = selectClause(entries, clause);
      if (result.error) {
        process.stderr.write(`  ${paint('red', '✖')} ${result.error}\n`);
        continue;
      }
      if (!result.indices.length) {
        process.stderr.write(`  ${paint('dim', 'no matches')}\n`);
        continue;
      }
      printPreview(entries, result.indices, 20);
      continue;
    }

    let mode = 'add';
    let body = raw;
    if (/^drop\s+/i.test(raw)) {
      mode = 'drop';
      body = raw.replace(/^drop\s+/i, '');
    } else if (/^only\s+/i.test(raw)) {
      mode = 'only';
      body = raw.replace(/^only\s+/i, '');
    }

    const result = selectClause(entries, body);
    if (result.error) {
      process.stderr.write(`  ${paint('red', '✖')} ${result.error}\n`);
      continue;
    }
    if (!result.indices.length) {
      process.stderr.write(`  ${paint('dim', 'no tracks match')}\n`);
      continue;
    }

    if (mode === 'only') selected.clear();
    for (const index of result.indices) {
      if (mode === 'drop') selected.delete(index);
      else selected.add(index);
    }
    process.stderr.write(
      `  ${paint('green', mode === 'drop' ? '−' : '+')} ${result.indices.length} matched · ${selected.size}/${entries.length} selected\n`,
    );
    printPreview(entries, result.indices, 4);
  }

  const indices = [...selected].sort((a, b) => a - b);
  process.stderr.write(
    `  ${paint('green', '✔')} ${indices.length}/${entries.length} tracks selected\n`,
  );
  return indices;
}

/**
 * Resolve playlist selection flags (or an interactive choice) into download
 * parameters.
 *
 * @param {object} options
 * @param {object} options.source
 * @param {object} options.opts
 * @param {object} [options.choice]
 * @param {object} [options.prompter]
 * @param {object} options.native
 * @param {AbortSignal} [options.signal]
 * @param {boolean} [options.canPrompt]
 * @returns {Promise<null | { listed?: boolean, cancelled?: boolean, playlist?: object, indices?: number[], items?: string }>}
 */
export async function resolveTrackSelection({
  source,
  opts,
  choice,
  prompter,
  native,
  signal,
  canPrompt = false,
}) {
  const requested = Boolean(
    opts.tracks || opts.selectTracks || opts.listTracks || choice?.selectTracks,
  );
  if (!requested) return null;
  if (!isPlaylistSource(source)) {
    throw new Error('This link is not a playlist or mix, so there are no tracks to select.');
  }
  if (opts.selectTracks && !canPrompt) {
    throw new Error(
      '--select-tracks needs an interactive terminal; use --tracks "<selector>" instead',
    );
  }

  const playlist = await listPlaylist(source.url, {
    native,
    signal,
    proxy: opts.proxy || '',
    playerClient: opts.playerClient || '',
    cookiesFromBrowser: opts.cookiesFromBrowser || '',
    limit: opts.trackLimit || 500,
  });

  if (opts.listTracks) {
    printTrackList(playlist);
    return { listed: true, playlist };
  }

  let indices;
  if (opts.tracks) {
    const result = evaluateExpression(opts.tracks, playlist.entries);
    if (result.error) throw new Error(result.error);
    indices = result.indices;
    if (!indices.length) {
      throw new Error(
        'No tracks matched --tracks; run --list-tracks to inspect the entries.',
      );
    }
  } else {
    if (!prompter || !canPrompt) {
      throw new Error(
        'Track selection needs prompts; use --tracks "<selector>" for scripted runs',
      );
    }
    indices = await promptTrackSelection(playlist, prompter);
    if (!indices) return { cancelled: true, playlist };
    if (!indices.length) throw new Error('No tracks were selected.');
  }

  return {
    playlist,
    indices,
    items: buildPlaylistItems(indices),
  };
}

export default {
  printTrackList,
  promptTrackSelection,
  resolveTrackSelection,
};
