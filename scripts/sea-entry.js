/**
 * Entry point for the single-file release binary (Node SEA).
 *
 * esbuild inlines scripts/ytdlp-host.py as text; at startup it is written to a
 * versioned cache directory so the Python native bridge can run it. Any
 * yt-dlp / ffmpeg / spotdl binaries shipped next to the executable are picked
 * up automatically.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import hostSource from '../scripts/ytdlp-host.py';
import { main } from '../cli/main.js';

function ensureHostScript() {
  const dir = path.join(os.homedir(), '.cache', 'stream-save');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'ytdlp-host.py');
  let current = '';
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    current = '';
  }
  if (current !== hostSource) {
    fs.writeFileSync(file, hostSource);
  }
  process.env.STREAM_SAVE_HOST = file;
}

function useSiblingBinaries() {
  const dir = path.dirname(process.execPath);
  const exe = (name) =>
    path.join(dir, process.platform === 'win32' ? `${name}.exe` : name);
  const bind = (env, name) => {
    const candidate = exe(name);
    if (!process.env[env] && fs.existsSync(candidate)) {
      process.env[env] = candidate;
    }
  };
  bind('YTDLP_BIN', 'yt-dlp');
  bind('FFMPEG_BIN', 'ffmpeg');
  bind('SPOTDL_BIN', 'spotdl');
}

ensureHostScript();
useSiblingBinaries();

main(process.argv.slice(2))
  .then((code) => {
    if (Number.isInteger(code) && code !== 0) process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`${err?.stack || err}\n`);
    process.exitCode = 1;
  });
