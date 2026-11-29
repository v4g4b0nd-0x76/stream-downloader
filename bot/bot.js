/**
 * Telegram update handler: authorization, commands, download, upload.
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
 * @param {object} options
 * @param {object} options.config
 * @param {object} options.api
 * @param {(job: object) => Promise<object>} options.downloader
 * @param {() => Promise<string>} [options.versionText]
 * @param {Console} [options.logger]
 */
export function createBot({
  config,
  api,
  downloader,
  versionText = async () =>
    `Stream Save bot ${APP_VERSION}\nNode ${process.version}`,
  logger = console,
}) {
  /** @type {Map<string, {quality: string, format: string}>} */
  const states = new Map();
  const queues = new Map();

  const stateFor = (chatId) => {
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
  };

  /**
   * @param {number|string} chatId
   * @param {number} messageId
   * @param {string} text
   */
  async function safeEdit(chatId, messageId, text) {
    if (!messageId) return;
    try {
      await api.editMessageText(chatId, messageId, text);
    } catch {
      // Telegram rejects identical edits; progress lines are best-effort.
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
   * @param {number|string} chatId
   * @param {string} url
   */
  async function downloadAndSend(chatId, url) {
    const state = stateFor(chatId);
    let status = null;
    try {
      status = await api.sendMessage(chatId, '🔎 Reading link…');
    } catch {
      // A send failure will surface on the first edit/upload.
    }
    const messageId = status?.message_id;
    let lastEditAt = 0;
    let lastText = '';

    const edit = async (text, force = false) => {
      if (!force && text === lastText) return;
      lastText = text;
      await safeEdit(chatId, messageId, text);
    };

    let job = null;
    try {
      job = await downloader({
        url,
        quality: state.quality,
        format: state.format,
        strictQuality: state.qualityExplicit,
        strictFormat: state.formatExplicit,
        onProgress: (progress) => {
          const now = Date.now();
          if (now - lastEditAt < 3500) return;
          lastEditAt = now;
          void edit(formatProgress(progress));
        },
      });

      const title = short(job.source?.title || 'download', 200);
      const limitBytes = config.maxUploadMb * 1024 * 1024;
      const sent = [];
      const skipped = [];

      for (const file of job.files) {
        if (file.bytes > limitBytes) {
          skipped.push(file);
          continue;
        }
        const action =
          file.kind === 'video'
            ? 'upload_video'
            : file.kind === 'audio'
              ? 'upload_audio'
              : 'upload_document';
        await api.sendChatAction(chatId, action).catch(() => {});
        const buffer = await fs.promises.readFile(file.path);
        const payload = {
          filename: file.filename,
          buffer,
          mime: file.mime,
        };
        const options = {
          caption: captionFor(file, title, job.quality, job.format),
        };
        if (file.kind === 'video') await api.sendVideo(chatId, payload, options);
        else if (file.kind === 'audio') {
          await api.sendAudio(chatId, payload, options);
        } else {
          await api.sendDocument(chatId, payload, options);
        }
        sent.push(file);
      }

      if (sent.length) {
        const bytes = sent.reduce((sum, file) => sum + file.bytes, 0);
        await edit(
          `✅ Sent ${sent.length} file${sent.length === 1 ? '' : 's'} · ${formatBytes(bytes)}`,
          true,
        );
      } else {
        await edit('⚠️ Nothing was sent.', true);
      }

      if (skipped.length) {
        const details = skipped
          .map(
            (file) =>
              `${file.filename} (${formatBytes(file.bytes)})`,
          )
          .join(', ');
        await api
          .sendMessage(
            chatId,
            `⚠️ Skipped ${skipped.length} file${skipped.length === 1 ? '' : 's'} over the ${config.maxUploadMb} MB bot limit: ${details}. Try /quality 480p or /format mp3.`,
          )
          .catch(() => {});
      }
    } catch (err) {
      const message = short(err?.message || String(err));
      logger.error(`download failed for ${url}: ${message}`);
      await edit(`❌ ${message}`, true);
    } finally {
      if (job?.outDir) await removeJobDir(job.outDir);
    }
  }

  /**
   * @param {object} message
   * @param {object} command
   */
  async function handleCommand(message, command) {
    const chatId = message.chat.id;
    const state = stateFor(chatId);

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
   * @param {object} update
   */
  async function handleUpdate(update) {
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
      await api.sendMessage(
        message.chat.id,
        'Send me a video link (HLS, MP4/WebM, YouTube, or Spotify), or /help for commands.',
      );
      return;
    }

    for (const url of urls.slice(0, 5)) {
      await downloadAndSend(message.chat.id, url);
    }
  }

  /**
   * Serialize work per chat without blocking the poll loop.
   *
   * @param {object} update
   * @returns {Promise<void>}
   */
  function enqueue(update) {
    const chatId = String(update?.message?.chat?.id ?? 'unknown');
    const previous = queues.get(chatId) || Promise.resolve();
    const next = previous.then(
      () => handleUpdate(update),
      () => handleUpdate(update),
    );
    queues.set(chatId, next);
    const cleanup = () => {
      if (queues.get(chatId) === next) queues.delete(chatId);
    };
    void next.then(cleanup, (err) => {
      cleanup();
      logger.error(`update failed: ${err?.message || err}`);
    });
    return next;
  }

  /**
   * Wait for in-flight per-chat work, up to a cap, during shutdown.
   * @param {number} [timeoutMs]
   */
  async function drain(timeoutMs = 5000) {
    const pending = [...queues.values()];
    if (!pending.length) return;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  }

  return { handleUpdate, enqueue, drain, states };
}

export default createBot;
