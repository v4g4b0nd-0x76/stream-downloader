/**
 * Command palette data for the Stream Save TUI.
 *
 * "/" opens the palette: typing filters the available commands and the queue.
 * Commands cover the everyday defaults (audio, video, best, 720, start, …) so
 * common actions are one short query away; item matches jump to a queue entry.
 * Everything here is pure so behaviour is unit-testable without a terminal.
 */

import path from 'node:path';

export const PALETTE_COMMANDS = [
  { id: 'audio', keys: ['audio', 'mp3', 'song', 'music'], label: 'audio', desc: 'switch selected item to audio (mp3)' },
  { id: 'video', keys: ['video', 'mp4', 'movie'], label: 'video', desc: 'switch selected item to video (mp4)' },
  { id: 'best', keys: ['best', 'max', 'highest'], label: 'best', desc: 'use the best available quality' },
  { id: 'start', keys: ['start', 'download', 'd'], label: 'start', desc: 'download the selected item now' },
  { id: 'all', keys: ['all', 'D'], label: 'all', desc: 'download every item now' },
  { id: 'pause', keys: ['pause', 'resume', 'p'], label: 'pause', desc: 'pause / resume the dispatcher' },
  { id: 'add', keys: ['add', 'a', 'link', 'url'], label: 'add', desc: 'add a link to the queue' },
  { id: 'schedule', keys: ['schedule', 'sched', 's', 'time', 'at'], label: 'schedule', desc: 'schedule start/end time' },
  { id: 'chapters', keys: ['chapters', 'chapter', 'c', 'timestamps'], label: 'chapters', desc: 'load YouTube chapters' },
  { id: 'tracks', keys: ['tracks', 'track', 'select', 'playlist', 'mix'], label: 'tracks', desc: 'select playlist/mix tracks' },
  { id: 'telegram', keys: ['telegram', 't', 'bot', 'mega'], label: 'telegram', desc: 'send the link to @MegaSaverBot' },
  { id: 'remove', keys: ['remove', 'x', 'delete'], label: 'remove', desc: 'remove the selected item' },
  { id: 'retry', keys: ['retry', 'r', 'again'], label: 'retry', desc: 'retry a failed item' },
  { id: 'yank', keys: ['yank', 'copy', 'y'], label: 'yank', desc: 'copy the link to the clipboard' },
  { id: 'help', keys: ['help', '?', 'keys', 'bindings'], label: 'help', desc: 'show the key bindings' },
  { id: 'quit', keys: ['quit', 'q', 'exit'], label: 'quit', desc: 'quit and print the summary' },
];

/**
 * Filter queue items by slug, URL, chapter title, status, or format.
 * @param {Array<object>} items
 * @param {string} query
 */
export function filterItems(items, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => {
    const haystack = [
      path.basename(item.outDir || ''),
      item.url || '',
      item.chapter?.title || '',
      item.status || '',
      item.choice?.format || '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Rank commands for a query: exact > prefix > substring, empty lists all.
 * @param {string} query
 * @param {Array<object>} commands
 */
export function matchCommands(query, commands = PALETTE_COMMANDS) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return commands.slice();
  const scored = [];
  for (const command of commands) {
    let score = 0;
    for (const key of command.keys) {
      const k = key.toLowerCase();
      if (k === q) score = Math.max(score, 100);
      else if (k.startsWith(q)) score = Math.max(score, 80 - k.length);
      else if (k.includes(q)) score = Math.max(score, 40 - k.length);
    }
    if (score > 0) scored.push({ command, score });
  }
  scored.sort(
    (a, b) => b.score - a.score || a.command.label.localeCompare(b.command.label),
  );
  return scored.map((entry) => entry.command);
}

/**
 * Build palette results for the current input.
 * Empty input lists every command (the everyday defaults). A numeric query
 * also offers a quality shortcut. Queue items match by slug/url/etc.
 *
 * @param {string} query
 * @param {Array<object>} items
 */
export function buildPaletteResults(query, items) {
  const results = [];
  const raw = String(query || '').trim();
  const quality = raw.toLowerCase().match(/^(\d{3,4})p?$/);
  if (quality) {
    results.push({
      type: 'quality',
      value: quality[1],
      label: `quality ${quality[1]}p`,
      desc: `set the selected item's quality to ${quality[1]}p`,
    });
  }
  for (const command of matchCommands(raw)) {
    results.push({ type: 'command', label: command.label, desc: command.desc, command });
  }
  if (raw) {
    for (const item of filterItems(items, raw).slice(0, 5)) {
      results.push({
        type: 'item',
        item,
        label: `${String(item.id + 1).padStart(2, '0')} ${path.basename(item.outDir || '')}`,
        desc: 'jump to this queue item',
      });
    }
  }
  return results.slice(0, 10);
}
