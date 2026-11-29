/**
 * Long-poll loop for the Telegram bot.
 */

/**
 * @param {object} options
 * @param {object} options.api
 * @param {object} options.bot
 * @param {object} options.config
 * @param {AbortSignal} [options.signal]
 * @param {Console} [options.logger]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 */
export async function runBot({
  api,
  bot,
  config,
  signal,
  logger = console,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let offset = 0;

  while (!signal?.aborted) {
    let updates;
    try {
      updates = await api.getUpdates({
        offset,
        timeout: config.pollTimeout,
        signal,
      });
    } catch (err) {
      if (signal?.aborted) break;
      const message = err?.message || String(err);
      logger.error(`poll failed: ${message}`);
      if (/(^|\b)(401|404)\b/.test(message)) {
        throw new Error(`Telegram refused the bot token (${message})`);
      }
      if (/\b409\b/.test(message)) {
        logger.error(
          'Conflict: another bot instance or a webhook is consuming updates.',
        );
      }
      await sleep(3000);
      continue;
    }

    for (const update of updates || []) {
      offset = Math.max(offset, Number(update.update_id) + 1);
      bot.enqueue(update);
    }
  }
}

export default runBot;
