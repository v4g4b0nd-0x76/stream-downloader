/**
 * Telegram bot entry point.
 *
 * Env: TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USER (required);
 *      TELEGRAM_QUALITY, TELEGRAM_FORMAT, TELEGRAM_MAX_UPLOAD_MB,
 *      TELEGRAM_POLL_TIMEOUT, STREAM_SAVE_DATA (optional).
 */

import { makeBrowserFetch } from '../lib/browser-fetch.js';
import { createNodeNativeBridge } from '../engine/native-node.js';
import { searchSources } from '../engine/search.js';
import { safeNativeCheck } from '../cli/jobs.js';
import { parseBotConfig, BOT_HELP } from './config.js';
import { createTelegramApi } from './telegram-api.js';
import { createDownloader, createInspector } from './download.js';
import { compactToFit } from './compress.js';
import { createBot } from './bot.js';
import { BOT_COMMAND_MENU } from './commands.js';
import { runBot } from './run.js';
import { APP_VERSION } from './version.js';

/**
 * @param {object} native
 * @returns {Promise<string>}
 */
async function buildVersionText(native) {
  let info = {};
  try {
    info = await safeNativeCheck(native);
  } catch {
    info = {};
  }
  const lines = [`Stream Save bot ${APP_VERSION}`, `Node ${process.version}`];
  lines.push(
    `yt-dlp ${info.version || (info.available ? 'ready' : 'missing')}`,
  );
  lines.push(`ffmpeg ${info.ffmpeg ? 'ready' : 'missing'}`);
  lines.push(
    `spotDL ${info.spotdlVersion || (info.spotdl ? 'ready' : 'missing')}`,
  );
  return lines.join('\n');
}

/**
 * @param {string[]} [argv]
 * @param {object} [deps]
 * @param {Console} [deps.logger]
 * @param {object} [deps.config]
 * @param {object} [deps.api]
 * @param {object} [deps.native]
 * @param {Function} [deps.downloader]
 * @param {AbortSignal} [deps.signal]
 * @param {typeof fetch} [deps.fetchImpl]
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  const logger = deps.logger || console;

  let config;
  try {
    config = deps.config || parseBotConfig(argv);
  } catch (err) {
    logger.error(`✖ ${err.message}`);
    logger.error('Run with --help for usage.');
    return 1;
  }

  if (config.help) {
    process.stdout.write(BOT_HELP);
    return 0;
  }

  if (config.version) {
    process.stdout.write(`stream-save-bot ${APP_VERSION}\n`);
    return 0;
  }

  const fetchImpl = deps.fetchImpl || makeBrowserFetch();
  if (
    config.apiBase.includes('api.telegram.org') &&
    config.maxUploadMb > 50
  ) {
    logger.warn?.(
      `Cloud Bot API caps bot uploads at 50 MB; ${config.maxUploadMb} MB only works with a local Bot API server (TELEGRAM_API_BASE).`,
    );
  }
  const api =
    deps.api ||
    createTelegramApi({
      token: config.token,
      fetchImpl,
      baseUrl: config.apiBase,
    });
  const native = deps.native || createNodeNativeBridge();

  let me;
  try {
    me = await api.getMe();
  } catch (err) {
    logger.error(`✖ Telegram rejected the bot token: ${err.message}`);
    return 1;
  }

  const allowed = config.allowedUsername
    ? `@${config.allowedUsername}`
    : `id ${config.allowedUserId}`;
  logger.info(
    `Stream Save bot @${me.username || me.first_name || 'unknown'} · allowed ${allowed}`,
  );
  if (typeof api.setMyCommands === 'function') {
    await api.setMyCommands(BOT_COMMAND_MENU).catch(() => {});
  }

  const downloader =
    deps.downloader || createDownloader({ config, fetchImpl, native });
  const inspector =
    deps.inspector || createInspector({ fetchImpl, native });
  const searcher =
    deps.searcher ||
    ((query, options = {}) =>
      searchSources(query, { native, ...options }));
  const versionText = deps.versionText || (() => buildVersionText(native));
  const compactor =
    deps.compactor || (config.compress ? compactToFit : null);
  const bot =
    deps.bot ||
    createBot({
      config,
      api,
      downloader,
      inspector,
      compactor,
      searcher,
      versionText,
      logger,
    });

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  const external = deps.signal;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort);
  }

  try {
    await runBot({
      api,
      bot,
      config,
      signal: controller.signal,
      logger,
    });
  } finally {
    bot.shutdown?.();
    await bot.drain?.();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    external?.removeEventListener('abort', onExternalAbort);
  }

  return 0;
}

export default main;
