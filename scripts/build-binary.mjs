#!/usr/bin/env node
/**
 * Build a standalone Node SEA binary.
 *
 * Usage:
 *   node scripts/build-binary.mjs [--outdir dist] [--bot]
 *
 * Without --bot this builds `stream-save` (CLI/TUI); with --bot it builds
 * `stream-save-bot` (Telegram bot). Requires Node 20+ (SEA), and fetches
 * esbuild + postject via npx the first time.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const outIndex = args.indexOf('--outdir');
const isBot = args.includes('--bot');
const outDir = path.resolve(
  outIndex === -1
    ? path.join(root, isBot ? 'dist-bot' : 'dist')
    : args[outIndex + 1],
);

const target = isBot
  ? { entry: 'sea-bot-entry.js', bundle: 'stream-save-bot.cjs', name: 'stream-save-bot' }
  : { entry: 'sea-entry.js', bundle: 'stream-save.cjs', name: 'stream-save' };

const pkg = JSON.parse(
  fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
);

const ESBUILD_VERSION = '0.24.2';
const POSTJECT_VERSION = '1.0.0-alpha.6';
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const run = (cmd, cmdArgs, options = {}) =>
  execFileSync(cmd, cmdArgs, {
    stdio: 'inherit',
    shell: process.platform === 'win32' && /\.cmd$/i.test(cmd),
    ...options,
  });

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const bundle = path.join(outDir, target.bundle);
const versionModule = path.join(outDir, 'version-inject.js');
fs.writeFileSync(
  versionModule,
  `export const __STREAM_SAVE_VERSION__ = ${JSON.stringify(pkg.version || 'dev')};\n`,
);
console.log(`> bundling ${isBot ? 'Telegram bot' : 'CLI'}`);
run(NPX, [
  '--yes',
  `esbuild@${ESBUILD_VERSION}`,
  path.join(root, 'scripts', target.entry),
  '--bundle',
  '--platform=node',
  '--format=cjs',
  '--target=node20',
  '--outfile=' + bundle,
  '--loader:.py=text',
  '--inject:' + versionModule,
  '--log-level=warning',
]);

const seaConfig = path.join(outDir, 'sea-config.json');
const blob = path.join(outDir, 'sea-prep.blob');
fs.writeFileSync(
  seaConfig,
  JSON.stringify(
    { main: bundle, output: blob, disableExperimentalSEAWarning: true },
    null,
    2,
  ),
);

console.log('> generating SEA blob');
run(process.execPath, ['--experimental-sea-config', seaConfig]);

const name =
  process.platform === 'win32' ? `${target.name}.exe` : target.name;
const binary = path.join(outDir, name);
fs.copyFileSync(process.execPath, binary);
fs.chmodSync(binary, 0o755);

if (process.platform === 'darwin') {
  try {
    run('codesign', ['--remove-signature', binary]);
  } catch {
    // unsigned dev builds have nothing to remove
  }
}

console.log('> injecting blob');
run(NPX, [
  '--yes',
  `postject@${POSTJECT_VERSION}`,
  binary,
  'NODE_SEA_BLOB',
  blob,
  '--sentinel-fuse',
  FUSE,
]);

if (process.platform === 'darwin') {
  run('codesign', ['--sign', '-', binary]);
}

fs.rmSync(seaConfig, { force: true });
fs.rmSync(blob, { force: true });
fs.rmSync(bundle, { force: true });
fs.rmSync(versionModule, { force: true });

console.log(`> built ${binary}`);
