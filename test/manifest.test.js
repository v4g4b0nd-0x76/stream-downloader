import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

test('cross-browser manifest compatibility', () => {
  const manifestRaw = fs.readFileSync(path.join(root, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  assert.equal(manifest.manifest_version, 3);

  // Chrome MV3 requirement
  assert.equal(manifest.background?.service_worker, 'background.js');
  assert.equal(manifest.background?.type, 'module');

  // Firefox MV3 requirement
  assert.ok(Array.isArray(manifest.background?.scripts), 'background.scripts must be an array for Firefox MV3');
  assert.ok(manifest.background.scripts.includes('background.js'));

  // Gecko extension id
  const geckoId = manifest.browser_specific_settings?.gecko?.id;
  assert.ok(geckoId, 'Gecko extension ID must be defined in browser_specific_settings');

  // Check native messaging manifest for Firefox if directory exists
  const home = process.env.HOME || '';
  const firefoxHostPath = path.join(home, 'Library/Application Support/Mozilla/NativeMessagingHosts/com.stream_save.ytdlp.json');
  if (fs.existsSync(firefoxHostPath)) {
    const ffHost = JSON.parse(fs.readFileSync(firefoxHostPath, 'utf8'));
    assert.equal(ffHost.name, 'com.stream_save.ytdlp');
    assert.ok(Array.isArray(ffHost.allowed_extensions));
    assert.ok(ffHost.allowed_extensions.includes(geckoId));
  }

  // Check native messaging manifest for Chromium if directory exists
  const braveHostPath = path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/com.stream_save.ytdlp.json');
  if (fs.existsSync(braveHostPath)) {
    const braveHost = JSON.parse(fs.readFileSync(braveHostPath, 'utf8'));
    assert.equal(braveHost.name, 'com.stream_save.ytdlp');
    assert.ok(Array.isArray(braveHost.allowed_origins));
    assert.ok(braveHost.allowed_origins.some((o) => o.includes('odimjbgdeimdjlppdibjpbhjmmgaonfi')));
  }
});
