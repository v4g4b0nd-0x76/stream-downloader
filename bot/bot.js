/**
 * Telegram update handler: authorization, link suggestions, commands,
 * per-chat download scheduling, cancellation, and uploads.
 */

import fs from 'node:fs';

import { formatBytes } from '../engine/format.js';
import {
  BOT_COMMANDS,
  extractUrls,
  formatProgress,
  helpText,
  isAllowedUser,
  parseCommand,
  setStateFormat,
  setStateQuality,
  startText,
} from './commands.js';
import { APP_VERSION } from './version.js';
import { removeJobDir } from './download.js';

const PENDING_TTL_MS = 30 * 60 * 1000;

/**
 * @param {string} value
 * @param {number} [limit]
 * @returns {string}
 */
function short(value, limit = 500) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/**
 * @param {any} err
 * @returns {boolean}
 */
function isAbort(err) {
  return (
    err?.name === 'AbortError' ||
    /cancelled|canceled|aborted/i.test(String(err?.message || ''))
  );
}

/**
 * @param {object} options
 * @param {object} options.config
 * @param {object} options.api
 * @param {(job: object) => Promise<object>} options.downloader
 * @param {(url: string) => Promise<object>} [options.inspector]
 * @param {(job: object) => void} [options.onJob]
 * @param {(options: object) => Promise<object>} [options.compactor]
 * @param {() => Promise<string>} [options.versionText]
 * @param {Console} [options.logger]
 */
export function createBot({
  config,
  api,
  downloader,
  inspector = null,
  searcher = null,
  onJob = null,
  compactor = null,
  versionText = async () =>
    `Stream Save bot ${APP_VERSION}\nNode ${process.version}`,
  logger = console,
}) {
  /** @type {Map<string, {quality: string, format: string, qualityExplicit: boolean, formatExplicit: boolean}>} */
  const states = new Map();
  /** @type {Map<string, object>} */
  const jobs = new Map();
  /** @type {Map<string, {running: object|null, runningPromise: Promise|null, queue: object[]}>} */
  const chats = new Map();
  /** @type {Map<string, object>} */
  const pending = new Map();
  /** @type {Map<string, object>} */
  const searches = new Map();
  let counter = 0;

  const nextId = (prefix) => `${prefix}${(counter += 1)}`;

  /**
   * @param {number|string} chatId
   */
  function chatState(chatId) {
    const key = String(chatId);
    if (!states.has(key)) {
      states.set(key, {
        quality: config.quality || 'best',
        format: config.format || 'mp4',
        qualityExplicit: false,
        formatExplicit: false,
      });
    }
    return states.get(key);
  }

  /**
   * @param {number|string} chatId
   */
  function chatQueue(chatId) {
    const key = String(chatId);
    if (!chats.has(key)) {
      chats.set(key, { running: null, runningPromise: null, queue: [] });
    }
    return chats.get(key);
  }

  /**
   * @param {number|string} chatId
   * @returns {object[]}
   */
  function activeJobs(chatId) {
    const queue = chats.get(String(chatId));
    if (!queue) return [];
    return [queue.running, ...queue.queue].filter(
      (job) => job && (job.status === 'queued' || job.status === 'running'),
    );
  }

  /**
   * @param {object} job
   * @returns {string}
   */
  function jobLabel(job) {
    const title = job.title || short(job.url, 60);
    if (job.status === 'running') {
      return `${title} · ${Math.round(Number(job.percent) || 0)}%`;
    }
    return `${title} · queued`;
  }

  /**
   * @param {object} job
   */
  function finishJob(job) {
    jobs.delete(job.id);
    job.resolve?.({ status: job.status, result: job.result || null });
    job.resolve = null;
  }

  /**
   * @param {number|string} chatId
   */
  function pump(chatId) {
    const queue = chatQueue(chatId);
    if (queue.running) return;
    const job = queue.queue.shift();
    if (!job) return;
    if (job.status !== 'queued') {
      finishJob(job);
      pump(chatId);
      return;
    }
    queue.running = job;
    queue.runningPromise = runJob(job)
      .catch((err) => {
        logger.error(`job ${job.id} failed: ${err?.message || err}`);
      })
      .finally(() => {
        queue.running = null;
        queue.runningPromise = null;
        finishJob(job);
        pump(chatId);
      });
  }

  /**
   * @param {number|string} chatId
   * @param {object} options
   * @returns {object} job
   */
  function submitJob(chatId, options = {}) {
    const job = {
      id: nextId('j'),
      chatId: String(chatId),
      url: options.url,
      quality: options.quality ?? null,
      format: options.format ?? null,
      strictQuality: !!options.strictQuality,
      strictFormat: !!options.strictFormat,
      title: options.title || '',
      status: 'queued',
      percent: 0,
      messageId: null,
      controller: null,
      cancelled: false,
      createdAt: Date.now(),
      result: null,
      resolve: null,
    };
    job.done = new Promise((resolve) => {
      job.resolve = resolve;
    });
    jobs.set(job.id, job);
    chatQueue(job.chatId).queue.push(job);
    onJob?.(job);
    pump(job.chatId);
    return job;
  }

  /**
   * @param {object} job
   * @returns {boolean}
   */
  function cancelJob(job) {
    if (!job || !['queued', 'running'].includes(job.status)) return false;
    job.cancelled = true;
    job.status = 'cancelled';
    const queue = chats.get(job.chatId);
    if (queue) {
      const index = queue.queue.indexOf(job);
      if (index >= 0) queue.queue.splice(index, 1);
      if (queue.running === job) job.controller?.abort();
    }
    if (!queue || queue.running !== job) finishJob(job);
    if (queue) pump(job.chatId);
    return true;
  }

  /**
   * @param {number|string} chatId
   * @param {number} messageId
   * @param {string} text
   * @param {object} [extra]
   */
  async function safeEdit(chatId, messageId, text, extra) {
    if (!messageId) return;
    try {
      await api.editMessageText(chatId, messageId, text, extra);
    } catch {
      // Telegram rejects identical edits; status lines are best-effort.
    }
  }

  /**
   * @param {{ filename: string }} file
   * @param {string} title
   * @param {object|null} quality
   * @param {string} format
   */
  function captionFor(file, title, quality, format) {
    const lines = [title];
    const facts = [];
    if (quality?.label) facts.push(`quality ${quality.label}`);
    if (format) facts.push(`format ${format}`);
    if (facts.length) lines.push(facts.join(' · '));
    lines.push(file.filename);
    return short(lines.join('\n'), 1000);
  }

  /**
   * @param {object} job
   * @param {object} result
   * @returns {Promise<{ sent: number, compressed: number }>}
   */
  async function uploadFiles(job, result) {
    const title = short(job.title || result.source?.title || 'download', 200);
    const limitBytes = config.maxUploadMb * 1024 * 1024;
    const sent = [];
    const skipped = [];
    let compressed = 0;

    for (const file of result.files) {
      if (job.cancelled) break;
      let upload = file;

      if (file.bytes > limitBytes) {
        if (!compactor) {
          skipped.push({ ...file, reason: 'compression is disabled' });
          continue;
        }
        await safeEdit(
          job.chatId,
          job.messageId,
          `🗜 Compressing ${short(file.filename, 60)} to fit ${config.maxUploadMb} MB…`,
          true,
        );
        try {
          upload = await compactor({
            file,
            maxBytes: limitBytes,
            signal: job.controller?.signal,
          });
          compressed += 1;
        } catch (err) {
          if (job.cancelled || isAbort(err)) break;
          skipped.push({
            ...file,
            reason: short(err?.message || err, 120),
          });
          continue;
        }
      }

      if (upload.bytes > limitBytes) {
        skipped.push({
          ...upload,
          reason: 'still over the limit after compression',
        });
        continue;
      }

      const action =
        upload.kind === 'video'
          ? 'upload_video'
          : upload.kind === 'audio'
            ? 'upload_audio'
            : 'upload_document';
      await api.sendChatAction(job.chatId, action).catch(() => {});
      const buffer = await fs.promises.readFile(upload.path);
      const payload = {
        filename: upload.filename,
        buffer,
        mime: upload.mime,
      };
      const caption = captionFor(
        upload,
        title,
        result.quality,
        result.format,
      );
      const options = {
        caption: upload.compacted
          ? `${caption}\ncompressed to fit Telegram's limit`
          : caption,
      };
      if (upload.kind === 'video') {
        await api.sendVideo(job.chatId, payload, options);
      } else if (upload.kind === 'audio') {
        await api.sendAudio(job.chatId, payload, options);
      } else {
        await api.sendDocument(job.chatId, payload, options);
      }
      sent.push(upload);
    }

    if (skipped.length && !job.cancelled) {
      const details = skipped
        .map(
          (file) =>
            `${file.filename} (${formatBytes(file.bytes)}${
              file.reason ? ` — ${file.reason}` : ''
            })`,
        )
        .join(', ');
      await api.sendMessage(
        job.chatId,
        `⚠️ Skipped ${skipped.length} file${skipped.length === 1 ? '' : 's'} over the ${config.maxUploadMb} MB bot limit: ${details}. Try /quality 480p or /format mp3.`,
      );
    }

    return { sent: sent.length, compressed };
  }

  /**
   * @param {object} job
   */
  async function runJob(job) {
    job.status = 'running';
    job.controller = new AbortController();
    const state = chatState(job.chatId);
    const quality = job.quality || state.quality;
    const format = job.format || state.format;

    const status = await api
      .sendMessage(job.chatId, '🔎 Reading link…')
      .catch(() => null);
    job.messageId = status?.message_id;

    let lastEditAt = 0;
    let lastText = '';
    const edit = async (text, force = false) => {
      if (!force && text === lastText) return;
      lastText = text;
      await safeEdit(job.chatId, job.messageId, text);
    };

    let result = null;
    try {
      result = await downloader({
        url: job.url,
        quality,
        format,
        strictQuality: job.strictQuality,
        strictFormat: job.strictFormat,
        signal: job.controller.signal,
        onSource: (source) => {
          if (source?.title) job.title = source.title;
          job.source = source;
        },
        onProgress: (progress) => {
          job.percent = Number(progress?.percent) || job.percent;
          const now = Date.now();
          if (now - lastEditAt < 3500) return;
          lastEditAt = now;
          void edit(formatProgress(progress));
        },
      });

      job.title = job.title || result.source?.title || job.url;
      const upload = await uploadFiles(job, result);
      job.result = result;
      if (job.cancelled) {
        job.status = 'cancelled';
        await edit('🛑 Cancelled.', true);
        return result;
      }
      job.status = 'done';
      await edit(
        upload.sent
          ? `✅ Sent ${upload.sent} file${upload.sent === 1 ? '' : 's'}${
              upload.compressed ? ' · compressed' : ''
            }`
          : '⚠️ Nothing was sent.',
        true,
      );
    } catch (err) {
      if (job.cancelled || isAbort(err)) {
        job.status = 'cancelled';
        await edit('🛑 Cancelled.', true);
      } else {
        job.status = 'failed';
        job.error = short(err?.message || err);
        logger.error(`download failed for ${job.url}: ${job.error}`);
        await edit(`❌ ${job.error}`, true);
      }
    } finally {
      if (result?.outDir) await removeJobDir(result.outDir);
    }

    return result;
  }

  /**
   * @param {object} source
   * @param {{ quality?: string, format?: string }} state
   * @returns {string}
   */
  function suggestionText(source, state) {
    const bestQuality =
      source.qualities?.[0]?.label || source.qualities?.[0]?.id || '';
    const bestFormat = source.formats?.[0] || '';
    const suggested = [bestQuality, bestFormat].filter(Boolean).join(' · ');
    const lines = [`🎬 ${short(source.title || 'Link', 120)}`];
    if (suggested) lines.push(`Suggested: ${suggested}`);
    if (state.quality) {
      lines.push(
        `Defaults: quality ${state.quality} · format ${state.format}`,
      );
    }
    lines.push('', 'Pick a quality or format:');
    return lines.join('\n');
  }

  /**
   * @param {object} entry
   * @param {{ quality?: string, format?: string }} state
   */
  function suggestionKeyboard(entry, state) {
    const rows = [];
    const qualities = (entry.source.qualities || [])
      .filter((item) => item.label || item.id)
      .slice(0, 6);
    const formats = (entry.source.formats || []).slice(0, 4);
    const mark = (value, selected) =>
      `${selected ? '• ' : ''}${short(value, 40)}`;

    rows.push([
      {
        text: '⭐ Download best',
        callback_data: `dl:${entry.id}:best`,
      },
    ]);

    if (qualities.length) {
      rows.push(
        qualities.map((item, index) => ({
          text: mark(item.label || item.id, item.label === state.quality),
          callback_data: `dl:${entry.id}:q:${index}`,
        })),
      );
    }
    if (formats.length) {
      rows.push(
        formats.map((format, index) => ({
          text: mark(format, format === state.format),
          callback_data: `dl:${entry.id}:f:${index}`,
        })),
      );
    }

    return { inline_keyboard: rows };
  }

  /**
   * Search across enabled platforms and offer the results as buttons.
   *
   * @param {number|string} chatId
   * @param {string} query
   */
  async function handleSearch(chatId, query) {
    const text = String(query || '').trim();
    if (!text) {
      await api.sendMessage(chatId, 'Use /search <query> or send a title to search.');
      return;
    }
    if (!searcher) {
      await api.sendMessage(chatId, 'Search is not available in this build.');
      return;
    }

    try {
      await api.sendMessage(chatId, `🔎 Searching for “${short(text, 80)}”…`);
    } catch {
      // A status message is best-effort; the results follow.
    }

    let results = [];
    try {
      results = await searcher(text, { limit: 8 });
    } catch (err) {
      await api.sendMessage(chatId, `❌ Search failed: ${err?.message || err}`);
      return;
    }
    if (!results.length) {
      await api.sendMessage(chatId, `No results for “${short(text, 80)}”.`);
      return;
    }

    const entry = {
      id: nextId('s'),
      chatId: String(chatId),
      results,
      createdAt: Date.now(),
    };
    searches.set(entry.id, entry);
    for (const [key, value] of searches) {
      if (Date.now() - value.createdAt > PENDING_TTL_MS) searches.delete(key);
    }

    const rows = results.slice(0, 8).map((result, index) => [
      {
        text: `${index + 1}. ${short(result.title, 46)}${
          result.platformLabel ? ` · ${short(result.platformLabel, 14)}` : ''
        }`,
        callback_data: `sr:${entry.id}:${index}`,
      },
    ]);

    await api.sendMessage(
      chatId,
      [
        `🔎 Results for “${short(text, 80)}”`,
        '',
        'Pick a result to see its qualities and download it.',
      ].join('\n'),
      { reply_markup: { inline_keyboard: rows } },
    );
  }

  /**
   * Inspect a link and offer its quality/format choices.
   *
   * @param {number|string} chatId
   * @param {string} url
   */
  async function handleLink(chatId, url) {
    let source = null;
    if (inspector) {
      try {
        source = await inspector(url);
      } catch (err) {
        logger.info(`inspect failed for ${url}: ${err?.message || err}`);
      }
    }

    const entry = {
      id: nextId('p'),
      chatId: String(chatId),
      url,
      source: source || {
        title: '',
        qualities: [],
        formats: [],
      },
      createdAt: Date.now(),
      messageId: null,
    };
    pending.set(entry.id, entry);

    for (const [key, value] of pending) {
      if (Date.now() - value.createdAt > PENDING_TTL_MS) pending.delete(key);
    }

    try {
      const message = await api.sendMessage(
        chatId,
        suggestionText(entry.source, chatState(chatId)),
        { reply_markup: suggestionKeyboard(entry, chatState(chatId)) },
      );
      entry.messageId = message?.message_id;
    } catch (err) {
      pending.delete(entry.id);
      throw err;
    }
  }

  /**
   * @param {number|string} chatId
   */
  async function handleCancel(chatId) {
    const list = activeJobs(chatId);
    if (!list.length) {
      await api.sendMessage(chatId, 'Nothing to cancel.');
      return;
    }

    const lines = ['🛑 Which download should I cancel?'];
    list.forEach((job, index) => {
      lines.push(`${index + 1}. ${jobLabel(job)}`);
    });

    const keyboard = {
      inline_keyboard: list.slice(0, 8).map((job) => [
        {
          text: short(jobLabel(job), 55),
          callback_data: `cancel:${job.id}`,
        },
      ]),
    };

    await api.sendMessage(chatId, lines.join('\n'), {
      reply_markup: keyboard,
    });
  }

  /**
   * @param {object} message
   * @param {object} command
   */
  async function handleCommand(message, command) {
    const chatId = message.chat.id;
    const state = chatState(chatId);

    switch (command.name) {
      case 'start':
        await api.sendMessage(chatId, startText(state));
        return;
      case 'help':
        await api.sendMessage(chatId, helpText(state));
        return;
      case 'quality': {
        if (!command.arg) {
          await api.sendMessage(
            chatId,
            `Quality: ${state.quality}\nUse /quality best, auto, or a height such as 480p, 720p, 1080p.`,
          );
          return;
        }
        try {
          const quality = setStateQuality(state, command.arg);
          state.qualityExplicit = !/^(best|auto)$/i.test(quality);
          await api.sendMessage(chatId, `✅ Quality set to ${quality}`);
        } catch (err) {
          await api.sendMessage(chatId, `❌ ${err.message}`);
        }
        return;
      }
      case 'format': {
        if (!command.arg) {
          await api.sendMessage(
            chatId,
            `Format: ${state.format}\nUse /format mp4, mp3, m4a, ts, webm, mkv, flac, or auto.`,
          );
          return;
        }
        try {
          const format = setStateFormat(state, command.arg);
          state.formatExplicit = format !== 'auto';
          await api.sendMessage(chatId, `✅ Format set to ${format}`);
        } catch (err) {
          await api.sendMessage(chatId, `❌ ${err.message}`);
        }
        return;
      }
      case 'search':
        await handleSearch(chatId, command.arg);
        return;
      case 'cancel':
        await handleCancel(chatId);
        return;
      case 'version':
        await api.sendMessage(chatId, await versionText());
        return;
      case 'id':
        await api.sendMessage(
          chatId,
          `Telegram user id: ${message.from.id}${
            message.from.username ? ` · @${message.from.username}` : ''
          }`,
        );
        return;
      default:
        await api.sendMessage(
          chatId,
          `Unknown command. Send /help to see what I can do.`,
        );
    }
  }

  /**
   * @param {object} query
   */
  async function handleCallback(query) {
    const user = query?.from;
    if (!isAllowedUser(user, config)) {
      logger.info(`ignored callback from ${user?.id || 'unknown'}`);
      return;
    }

    const chatId = query?.message?.chat?.id;
    const messageId = query?.message?.message_id;
    const data = String(query?.data || '');
    const answer = (text, showAlert = false) => {
      const promise = api.answerCallbackQuery?.(query.id, {
        text,
        show_alert: showAlert,
      });
      return promise?.catch?.(() => {}) || Promise.resolve();
    };

    if (!chatId) {
      await answer('This action is not available here.', true);
      return;
    }

    if (data.startsWith('cancel:')) {
      const job = jobs.get(data.slice('cancel:'.length));
      if (!job || !['queued', 'running'].includes(job.status)) {
        await answer('That download already finished.');
        return;
      }
      const label = jobLabel(job);
      cancelJob(job);
      await answer(`Cancelled ${short(label, 50)}`);
      await safeEdit(chatId, messageId, `🛑 Cancelled: ${short(label, 120)}`, {
        reply_markup: { inline_keyboard: [] },
      });
      return;
    }

    if (data.startsWith('sr:')) {
      const [, searchId, rawIndex] = data.split(':');
      const entry = searches.get(searchId);
      if (
        !entry ||
        entry.chatId !== String(chatId) ||
        Date.now() - entry.createdAt > PENDING_TTL_MS
      ) {
        searches.delete(searchId);
        await answer('These results expired — search again.', true);
        return;
      }
      const result = entry.results[Number(rawIndex)];
      if (!result) {
        await answer('That result is no longer available.', true);
        return;
      }
      await answer('Inspecting…');
      await safeEdit(
        chatId,
        messageId,
        `🔎 ${short(result.title, 100)}${
          result.platformLabel ? `\n${result.platformLabel}` : ''
        }`,
        { reply_markup: { inline_keyboard: [] } },
      );
      await handleLink(chatId, result.url);
      return;
    }

    if (data.startsWith('dl:')) {
      const [, pendingId, kind, rawIndex] = data.split(':');
      const entry = pending.get(pendingId);
      if (
        !entry ||
        entry.chatId !== String(chatId) ||
        Date.now() - entry.createdAt > PENDING_TTL_MS
      ) {
        pending.delete(pendingId);
        await answer('This link expired — send it again.', true);
        return;
      }

      const state = chatState(chatId);
      let quality = state.quality;
      let format = state.format;
      let strictQuality = state.qualityExplicit;
      let strictFormat = state.formatExplicit;

      if (kind === 'q') {
        const choice = (entry.source.qualities || [])[Number(rawIndex)];
        if (!choice) {
          await answer('That quality is no longer available.', true);
          return;
        }
        quality = choice.label || choice.id;
        strictQuality = true;
        strictFormat = false;
      } else if (kind === 'f') {
        const choice = (entry.source.formats || [])[Number(rawIndex)];
        if (!choice) {
          await answer('That format is no longer available.', true);
          return;
        }
        format = choice;
        strictFormat = true;
        strictQuality = state.qualityExplicit;
      } else if (kind !== 'best') {
        await answer('Unknown choice.', true);
        return;
      }

      pending.delete(pendingId);
      const summary = `${quality} · ${format}`;
      await answer(`Starting ${summary}`);
      await safeEdit(
        chatId,
        messageId,
        `⬇ ${short(entry.source.title || 'Link', 100)}\n${summary}`,
        { reply_markup: { inline_keyboard: [] } },
      );
      submitJob(chatId, {
        url: entry.url,
        quality,
        format,
        strictQuality,
        strictFormat,
        title: entry.source.title || '',
      });
    }
  }

  /**
   * @param {object} update
   */
  async function handleUpdate(update) {
    if (update?.callback_query) {
      await handleCallback(update.callback_query);
      return;
    }

    const message = update?.message;
    if (!message) return;

    const user = message.from;
    if (!isAllowedUser(user, config)) {
      logger.info(
        `ignored update from ${user?.id || 'unknown'}${user?.username ? ` (@${user.username})` : ''}`,
      );
      return;
    }

    const text = String(message.text || message.caption || '').trim();
    if (!text) return;

    const command = parseCommand(text);
    if (command) {
      if (!BOT_COMMANDS.includes(command.name)) {
        await api.sendMessage(
          message.chat.id,
          'Unknown command. Send /help to see what I can do.',
        );
        return;
      }
      await handleCommand(message, command);
      return;
    }

    const urls = extractUrls(text);
    if (!urls.length) {
      if (text.length >= 2) {
        await handleSearch(message.chat.id, text);
        return;
      }
      await api.sendMessage(
        message.chat.id,
        'Send me a video link or a search query, or /help for commands.',
      );
      return;
    }

    for (const url of urls.slice(0, 5)) {
      await handleLink(message.chat.id, url);
    }
  }

  /**
   * @param {object} update
   * @returns {Promise<void>}
   */
  function enqueue(update) {
    return handleUpdate(update).catch((err) => {
      logger.error(`update failed: ${err?.message || err}`);
    });
  }

  /**
   * Abort running jobs and drop queued ones (shutdown).
   */
  function shutdown() {
    for (const queue of chats.values()) {
      if (queue.running) queue.running.controller?.abort();
      for (const job of queue.queue.splice(0)) {
        if (job.status === 'queued') {
          job.cancelled = true;
          job.status = 'cancelled';
          finishJob(job);
        }
      }
    }
  }

  /**
   * Wait for in-flight downloads, up to a cap, during shutdown.
   * @param {number} [timeoutMs]
   */
  async function drain(timeoutMs = 5000) {
    const pendingRuns = [...chats.values()]
      .map((queue) => queue.runningPromise)
      .filter(Boolean);
    if (!pendingRuns.length) return;
    await Promise.race([
      Promise.allSettled(pendingRuns),
      new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  }

  return {
    handleUpdate,
    enqueue,
    drain,
    shutdown,
    submitJob,
    cancelJob,
    activeJobs,
    states,
    jobs,
    pending,
    searches,
  };
}

export default createBot;
