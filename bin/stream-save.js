#!/usr/bin/env node

import { main } from '../cli/main.js';

main()
  .then((code) => {
    if (Number.isInteger(code) && code !== 0) process.exitCode = code;
  })
  .catch((err) => {
    console.error(err?.stack || err);
    process.exitCode = 1;
  });
