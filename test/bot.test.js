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

const SOURCE = {
  kind: 'progressive',
  title: 'Test clip',
  qualities: [
    { id: 'https://cdn.test/clip-480p.mp4', label: '480p' },
    { id: 'https://cdn.test/clip-360p.mp4', label: '360p' },
  ],
  formats: ['mp4', 'mp3'],
};

function createFakeApi() {
  let nextId = 100;
  const messages = [];
  const edits = [];
  const uploads = [];
  const actions = [];
  const answers = [];
  return {
    messages,
    edits,
    uploads,
    actions,
    answers,
    async sendMessage(chatId, text, extra = {}) {
      messages.push({ chatId, text, extra });
      return { message_id: (nextId += 1) };
    },
    async editMessageText(chatId, messageId, text, extra = {}) {
      edits.push({ chatId, messageId, text, extra });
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
    async answerCallbackQuery(id, extra = {}) {
      answers.push({ id, ...extra });
      return true;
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

function callbackUpdate(data, options = {}) {
  return {
    update_id: 2,
    callback_query: {
      id: 'cb-1',
      from: options.from || { id: 42, username: 'owner' },
      data,
      message: {
        message_id: options.messageId || 555,
        chat: { id: options.chatId ?? 77 },
      },
    },
  };
}

function makeResult({ bytes = 5, filename = 'clip.mp4', kind = 'video' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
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
}

function makeDownloader({ bytes = 5 } = {}) {
  const calls = [];
  const downloader = async (job) => {
    calls.push(job);
    return makeResult({ bytes });
  };
  downloader.calls = calls;
  return downloader;
}

function makeBot(overrides = {}) {
  const api = overrides.api || createFakeApi();
  const downloader = overrides.downloader || makeDownloader();
  const created = [];
  const bot = createBot({
    config: { ...CONFIG, ...(overrides.config || {}) },
    api,
    downloader,
    inspector: overrides.inspector || (async () => SOURCE),
    onJob: overrides.onJob || ((job) => created.push(job)),
    compactor: overrides.compactor || null,
    versionText: overrides.versionText || (async () => 'Stream Save bot test'),
    logger: { info() {}, error() {} },
  });
  return { bot, api, downloader, created };
}

async function openLink(bot, text = 'https://cdn.test/clip.mp4') {
  await bot.handleUpdate(update(text));
  return [...bot.pending.keys()].pop();
}

async function choose(bot, created, data) {
  await bot.handleUpdate(callbackUpdate(data));
  const job = created[created.length - 1];
  assert.ok(job, 'expected a download job');
  await job.done;
  return job;
}

describe('telegram bot handler', () => {
  it('ignores messages and callbacks from users other than the configured one', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(
      update('/help', { from: { id: 9, username: 'stranger' } }),
    );
    await bot.handleUpdate(
      callbackUpdate('dl:p1:best', {
        from: { id: 9, username: 'stranger' },
      }),
    );
    assert.equal(api.messages.length, 0);
    assert.equal(api.answers.length, 0);
  });

  it('answers /start and /help with the command list', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(update('/help'));
    assert.match(api.messages[0].text, /\/quality/);
    assert.match(api.messages[0].text, /\/cancel/);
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

  it('suggests qualities and formats instead of downloading immediately', async () => {
    const { bot, api, downloader } = makeBot();
    const pendingId = await openLink(bot);

    assert.equal(downloader.calls.length, 0);
    const message = api.messages[0];
    assert.match(message.text, /Suggested: 480p · mp4/);
    assert.match(message.text, /Pick a quality or format/);

    const buttons = message.extra.reply_markup.inline_keyboard.flat();
    const data = buttons.map((button) => button.callback_data);
    assert.ok(data.includes(`dl:${pendingId}:best`));
    assert.ok(data.includes(`dl:${pendingId}:q:0`));
    assert.ok(data.includes(`dl:${pendingId}:q:1`));
    assert.ok(data.includes(`dl:${pendingId}:f:0`));
    assert.ok(data.includes(`dl:${pendingId}:f:1`));
    assert.match(
      buttons.map((button) => button.text).join(' '),
      /⭐ Download best/,
    );
  });

  it('downloads with the saved defaults after choosing best', async () => {
    const { bot, api, downloader, created } = makeBot();
    const pendingId = await openLink(bot);
    const job = await choose(bot, created, `dl:${pendingId}:best`);

    assert.equal(downloader.calls.length, 1);
    assert.equal(downloader.calls[0].quality, 'best');
    assert.equal(downloader.calls[0].format, 'mp4');
    assert.equal(downloader.calls[0].strictQuality, false);
    assert.equal(downloader.calls[0].strictFormat, false);
    assert.equal(job.status, 'done');
    assert.equal(api.uploads.length, 1);
    assert.equal(api.uploads[0].kind, 'video');
    assert.match(api.uploads[0].options.caption, /Test clip/);
    assert.ok(api.edits.some((edit) => /✅ Sent 1 file/.test(edit.text)));
    assert.ok(fs.existsSync(job.result.outDir) === false);
  });

  it('downloads the selected quality and marks it strict', async () => {
    const { bot, downloader, created } = makeBot();
    await bot.handleUpdate(update('/format m4a'));
    const pendingId = await openLink(bot);
    await choose(bot, created, `dl:${pendingId}:q:1`);

    assert.equal(downloader.calls[0].quality, '360p');
    assert.equal(downloader.calls[0].strictQuality, true);
    assert.equal(downloader.calls[0].format, 'm4a');
    assert.equal(downloader.calls[0].strictFormat, false);
  });

  it('downloads with the selected format and marks it strict', async () => {
    const { bot, downloader, created } = makeBot();
    const pendingId = await openLink(bot);
    await choose(bot, created, `dl:${pendingId}:f:1`);

    assert.equal(downloader.calls[0].format, 'mp3');
    assert.equal(downloader.calls[0].strictFormat, true);
    assert.equal(downloader.calls[0].quality, 'best');
    assert.equal(downloader.calls[0].strictQuality, false);
  });

  it('expires stale choice buttons', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(callbackUpdate('dl:p999:best'));
    assert.equal(api.answers.length, 1);
    assert.match(api.answers[0].text, /expired/);
    assert.equal(api.answers[0].show_alert, true);
  });

  it('skips files above the upload limit when compression is unavailable', async () => {
    const { bot, api, created } = makeBot({
      config: { maxUploadMb: 0.000001 },
    });
    const pendingId = await openLink(bot);
    await choose(bot, created, `dl:${pendingId}:best`);

    assert.equal(api.uploads.length, 0);
    assert.ok(api.edits.some((edit) => /Nothing was sent/.test(edit.text)));
    assert.ok(api.messages.some((m) => /Skipped 1 file/.test(m.text)));
    assert.ok(
      api.messages.some((m) => /compression is disabled/.test(m.text)),
    );
  });

  it('compresses an over-limit file and uploads the compacted copy', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-compact-'));
    const compactedPath = path.join(dir, 'clip.compact.mp4');
    fs.writeFileSync(compactedPath, Buffer.alloc(1, 1));

    const compactor = async ({ maxBytes }) => {
      assert.ok(maxBytes > 0);
      return {
        kind: 'video',
        mime: 'video/mp4',
        ext: 'mp4',
        path: compactedPath,
        filename: 'clip.compact.mp4',
        bytes: 1,
        compacted: true,
      };
    };

    const { bot, api, created } = makeBot({
      compactor,
      config: { maxUploadMb: 0.000001 },
    });
    const pendingId = await openLink(bot);
    await choose(bot, created, `dl:${pendingId}:best`);

    assert.equal(api.uploads.length, 1);
    assert.equal(api.uploads[0].file.filename, 'clip.compact.mp4');
    assert.match(api.uploads[0].options.caption, /compressed to fit/);
    assert.ok(
      api.edits.some((edit) => /🗜 Compressing/.test(edit.text)),
    );
    assert.ok(
      api.edits.some((edit) => /✅ Sent 1 file · compressed/.test(edit.text)),
    );

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reports a compression failure instead of uploading', async () => {
    const compactor = async () => {
      throw new Error('ffmpeg is not available');
    };
    const { bot, api, created } = makeBot({
      compactor,
      config: { maxUploadMb: 0.000001 },
    });
    const pendingId = await openLink(bot);
    await choose(bot, created, `dl:${pendingId}:best`);

    assert.equal(api.uploads.length, 0);
    assert.ok(
      api.messages.some(
        (message) =>
          /Skipped 1 file/.test(message.text) &&
          /ffmpeg is not available/.test(message.text),
      ),
    );
  });

  it('reports download errors in the status message', async () => {
    const downloader = async () => {
      throw new Error('source unavailable');
    };
    const { bot, api, created } = makeBot({ downloader });
    const pendingId = await openLink(bot);
    await choose(bot, created, `dl:${pendingId}:best`);
    assert.ok(api.edits.some((edit) => /❌ source unavailable/.test(edit.text)));
  });

  it('lists and cancels a running download by button', async () => {
    let aborted = false;
    const downloader = ({ signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    const { bot, api } = makeBot({ downloader });

    const job = bot.submitJob(77, {
      url: 'https://cdn.test/slow.mp4',
      quality: 'best',
      format: 'mp4',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(job.status, 'running');

    await bot.handleUpdate(update('/cancel'));
    const prompt = api.messages.find((message) =>
      /Which download/.test(message.text),
    );
    assert.ok(prompt, 'expected a cancel prompt');
    const button = prompt.extra.reply_markup.inline_keyboard[0][0];
    assert.equal(button.callback_data, `cancel:${job.id}`);

    await bot.handleUpdate(callbackUpdate(button.callback_data));
    await job.done;
    assert.equal(job.status, 'cancelled');
    assert.equal(aborted, true);
    assert.ok(api.edits.some((edit) => /🛑 Cancelled\./.test(edit.text)));
  });

  it('removes a queued download and never starts it', async () => {
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const calls = [];
    const downloader = async (job) => {
      calls.push(job.url);
      await gate;
      return makeResult();
    };
    const { bot, api } = makeBot({ downloader });

    const first = bot.submitJob(77, { url: 'https://cdn.test/one.mp4' });
    const second = bot.submitJob(77, { url: 'https://cdn.test/two.mp4' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(calls, ['https://cdn.test/one.mp4']);

    await bot.handleUpdate(update('/cancel'));
    const prompt = api.messages.find((message) =>
      /Which download/.test(message.text),
    );
    const rows = prompt.extra.reply_markup.inline_keyboard;
    assert.equal(rows.length, 2);

    const cancelSecond = rows.find(
      (row) => row[0].callback_data === `cancel:${second.id}`,
    )[0];
    await bot.handleUpdate(callbackUpdate(cancelSecond.callback_data));
    await second.done;
    assert.equal(second.status, 'cancelled');

    release();
    await first.done;
    assert.equal(first.status, 'done');
    assert.deepEqual(calls, ['https://cdn.test/one.mp4']);
  });

  it('says there is nothing to cancel', async () => {
    const { bot, api } = makeBot();
    await bot.handleUpdate(update('/cancel'));
    assert.equal(api.messages[0].text, 'Nothing to cancel.');
  });

  it('serializes downloads per chat through the scheduler', async () => {
    const order = [];
    const downloader = async (job) => {
      order.push(`start ${job.url}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(`end ${job.url}`);
      return makeResult();
    };
    const { bot } = makeBot({ downloader });

    const first = bot.submitJob(77, { url: 'https://cdn.test/one.mp4' });
    const second = bot.submitJob(77, { url: 'https://cdn.test/two.mp4' });
    await Promise.all([first.done, second.done]);

    assert.deepEqual(order, [
      'start https://cdn.test/one.mp4',
      'end https://cdn.test/one.mp4',
      'start https://cdn.test/two.mp4',
      'end https://cdn.test/two.mp4',
    ]);
  });
});
