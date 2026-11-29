import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createBot } from '../bot/bot.js';

const CONFIG = {
  allowedUsername: 'owner',
  allowedUserId: '',
  quality: 'best',
  format: 'mp4',
  maxUploadMb: 50,
  dataDir: '',
};

function createFakeApi() {
  let nextId = 100;
  const messages = [];
  const edits = [];
  const uploads = [];
  const actions = [];
  return {
    messages,
    edits,
    uploads,
    actions,
    async sendMessage(chatId, text) {
      messages.push({ chatId, text });
      return { message_id: (nextId += 1) };
    },
    async editMessageText(chatId, messageId, text) {
      edits.push({ chatId, messageId, text });
      return true;
    },
    async sendChatAction(chatId, action) {
      actions.push({ chatId, action });
    },
    async sendVideo(chatId, file, options) {
      uploads.push({ kind: 'video', chatId, file, options });
    },
    async sendAudio(chatId, file, options) {
      uploads.push({ kind: 'audio', chatId, file, options });
    },
    async sendDocument(chatId, file, options) {
      uploads.push({ kind: 'document', chatId, file, options });
    },
  };
}

function update(text, messageOverrides = {}) {
  return {
    update_id: 1,
    message: {
      message_id: 5,
      chat: { id: 77 },
      from: { id: 42, username: 'owner' },
      text,
      ...messageOverrides,
    },
  };
}

function makeDownloader({ bytes = 5, filename = 'clip.mp4', kind = 'video' } = {}) {
  const dirs = [];
  const calls = [];
  const downloader = async (job) => {
    calls.push(job);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
    dirs.push(dir);
    const file = path.join(dir, filename);
    fs.writeFileSync(file, Buffer.alloc(bytes, 1));
    return {
      source: { title: 'Test clip', kind: 'progressive' },
      outDir: dir,
      files: [
        {
          path: file,
          filename,
          bytes,
          kind,
          mime: kind === 'video' ? 'video/mp4' : 'application/octet-stream',
        },
      ],
      quality: { label: '480p' },
      format: 'mp4',
    };
  };
  downloader.calls = calls;
  downloader.dirs = dirs;
  return downloader;
}

function makeBot(overrides = {}) {
  const api = overrides.api || createFakeApi();
  const downloader = overrides.downloader || makeDownloader();
  const bot = createBot({
    config: { ...CONFIG, ...(overrides.config || {}) },
    api,
    downloader,
    versionText: overrides.versionText || (async () => 'Stream Save bot test'),
    logger: { info() {}, error() {} },
  });
  return { bot, api, downloader };
}

describe('telegram bot handler', () => {
  it('ignores messages from users other than the configured one', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(
      update('/help', { from: { id: 9, username: 'stranger' } }),
    );
    assert.equal(api.messages.length, 0);
  });

  it('answers /start and /help with the command list', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(update('/help'));
    assert.match(api.messages[0].text, /\/quality/);
    await bot.handleUpdate(update('/start'));
    assert.match(api.messages[1].text, /Welcome to Stream Save/);
  });

  it('sets and shows quality and format per chat', async () => {
    const { bot, api } = makeBot();

    await bot.handleUpdate(update('/quality 720p'));
    await bot.handleUpdate(update('/quality'));
    await bot.handleUpdate(update('/format mp3'));
    await bot.handleUpdate(update('/format'));

    const state = bot.states.get('77');
    assert.equal(state.quality, '720p');
    assert.equal(state.format, 'mp3');
    assert.match(api.messages[0].text, /Quality set to 720p/);
    assert.match(api.messages[1].text, /Quality: 720p/);
    assert.match(api.messages[2].text, /Format set to mp3/);
    assert.match(api.messages[3].text, /Format: mp3/);
  });

  it('rejects invalid quality values', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(update('/quality ultra'));
    assert.match(api.messages[0].text, /❌/);
    assert.equal(bot.states.get('77').quality, 'best');
  });

  it('reports versions and the caller id', async () => {
    const { bot, api } = makeBot({
      versionText: async () => 'Stream Save bot 9.9.9',
    });
    await bot.handleUpdate(update('/version'));
    await bot.handleUpdate(update('/id'));
    assert.equal(api.messages[0].text, 'Stream Save bot 9.9.9');
    assert.match(api.messages[1].text, /42/);
    assert.match(api.messages[1].text, /@owner/);
  });

  it('downloads a link and uploads it as video, then cleans up', async () => {
    const { bot, api, downloader } = makeBot();
    await bot.handleUpdate(update('https://cdn.test/clip.mp4'));

    assert.equal(downloader.calls.length, 1);
    assert.equal(downloader.calls[0].quality, 'best');
    assert.equal(downloader.calls[0].format, 'mp4');
    assert.equal(api.uploads.length, 1);
    assert.equal(api.uploads[0].kind, 'video');
    assert.match(api.uploads[0].options.caption, /Test clip/);
    assert.match(api.uploads[0].options.caption, /quality 480p/);
    assert.ok(api.edits.some((edit) => /✅ Sent 1 file/.test(edit.text)));
    assert.equal(fs.existsSync(downloader.dirs[0]), false);
  });

  it('passes the selected quality and format to the downloader', async () => {
    const { bot, downloader } = makeBot();
    await bot.handleUpdate(update('/quality 360p'));
    await bot.handleUpdate(update('/format m4a'));
    await bot.handleUpdate(update('https://cdn.test/clip.mp4'));
    assert.equal(downloader.calls[0].quality, '360p');
    assert.equal(downloader.calls[0].format, 'm4a');
    assert.equal(downloader.calls[0].strictQuality, true);
    assert.equal(downloader.calls[0].strictFormat, true);
  });

  it('skips files above the upload limit instead of failing', async () => {
    const { bot, api } = makeBot({ config: { maxUploadMb: 0.000001 } });
    await bot.handleUpdate(update('https://cdn.test/clip.mp4'));

    assert.equal(api.uploads.length, 0);
    assert.ok(api.edits.some((edit) => /Nothing was sent/.test(edit.text)));
    assert.ok(api.messages.some((m) => /Skipped 1 file/.test(m.text)));
  });

  it('reports download errors in the status message', async () => {
    const downloader = async () => {
      throw new Error('source unavailable');
    };
    const { bot, api } = makeBot({ downloader });
    await bot.handleUpdate(update('https://cdn.test/clip.mp4'));
    assert.ok(api.edits.some((edit) => /❌ source unavailable/.test(edit.text)));
  });

  it('serializes work per chat through enqueue', async () => {
    const order = [];
    const downloader = async (job) => {
      order.push(`start ${job.url}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push(`end ${job.url}`);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
      fs.writeFileSync(path.join(dir, 'a.mp4'), 'x');
      return {
        source: { title: 'x' },
        outDir: dir,
        files: [
          {
            path: path.join(dir, 'a.mp4'),
            filename: 'a.mp4',
            bytes: 1,
            kind: 'video',
            mime: 'video/mp4',
          },
        ],
        quality: null,
        format: 'mp4',
      };
    };
    const { bot } = makeBot({ downloader });

    const first = bot.enqueue(update('https://cdn.test/one.mp4'));
    const second = bot.enqueue(update('https://cdn.test/two.mp4'));
    await Promise.all([first, second]);

    assert.deepEqual(order, [
      'start https://cdn.test/one.mp4',
      'end https://cdn.test/one.mp4',
      'start https://cdn.test/two.mp4',
      'end https://cdn.test/two.mp4',
    ]);
  });

  it('treats unknown commands as such', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(update('/bogus'));
    assert.match(api.messages[0].text, /Unknown command/);
  });
});
