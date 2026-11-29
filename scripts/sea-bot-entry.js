/**
 * Entry point for the single-file Telegram bot binary (Node SEA).
 */

import { prepareStandaloneRuntime } from './sea-bootstrap.js';
import { main } from '../bot/main.js';

prepareStandaloneRuntime();

main(process.argv.slice(2))
  .then((code) => {
    if (Number.isInteger(code) && code !== 0) process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`${err?.stack || err}\n`);
    process.exitCode = 1;
  });
