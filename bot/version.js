/**
 * Version shown by the bot's /version command.
 *
 * esbuild (or Docker) can define `__STREAM_SAVE_VERSION__`; otherwise fall back
 * to the STREAM_SAVE_VERSION env var and finally to "dev".
 */
export const APP_VERSION =
  typeof __STREAM_SAVE_VERSION__ === 'string'
    ? __STREAM_SAVE_VERSION__
    : process.env.STREAM_SAVE_VERSION || 'dev';

export default { APP_VERSION };
