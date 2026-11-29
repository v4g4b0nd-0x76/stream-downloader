import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createDownloader, mediaMeta, removeJobDir } from '../bot/download.js';
import { makeBrowserFetch } from '../lib/browser-fetch.js';

const CLIP = Buffer.alloc(4096, 7);

let server;
let baseUrl;
let tmpRoot;

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-download-test-'));
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/watch/video1234567') {
      const body = `<!doctype html><html><head><title>Demo.mp4 - Site.com</title></head>
        <body><video src="/media/clip-480p.mp4"></video></body></html>`;
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': Buffer.byteLength(body),
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (url.pathname === '/media/clip-480p.mp4') {
      res.writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': String(CLIP.length),
        'accept-ranges': 'bytes',
      });
      res.end(req.method === 'HEAD' ? undefined : CLIP);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const native = {
  check: async () => ({
    available: false,
    spotdl: false,
    spotdlVersion: '',
    ffmpeg: false,
  }),
};

describe('bot downloader', () => {
  it('maps media kinds and mime types by extension', () => {
    assert.equal(mediaMeta('a.mp4').kind, 'video');
    assert.equal(mediaMeta('a.mp3').kind, 'audio');
    assert.equal(mediaMeta('a.ts').kind, 'document');
    assert.equal(mediaMeta('a.mp4').mime, 'video/mp4');
    assert.equal(mediaMeta('a.m4a').mime, 'audio/mp4');
  });

  it('resolves a watch page, downloads the chosen quality, and lists files', async () => {
    const downloader = createDownloader({
      config: { dataDir: tmpRoot },
      fetchImpl: makeBrowserFetch(),
      native,
    });

    const progress = [];
    const job = await downloader({
      url: `${baseUrl}/watch/video1234567`,
      quality: '480p',
      format: 'mp4',
      onProgress: (p) => progress.push(p),
    });

    assert.equal(job.source.title, 'Demo');
    assert.equal(job.files.length, 1);
    assert.equal(job.files[0].filename, 'clip-480p.mp4');
    assert.equal(job.files[0].kind, 'video');
    assert.equal(job.files[0].bytes, CLIP.length);
    assert.ok(job.outDir.startsWith(tmpRoot));
    assert.ok(fs.existsSync(job.files[0].path));
    assert.ok(progress.some((p) => p.phase === 'download'));

    await removeJobDir(job.outDir);
    assert.equal(fs.existsSync(job.outDir), false);
  });

  it('rejects a quality the page does not provide when explicitly set', async () => {
    const downloader = createDownloader({
      config: { dataDir: tmpRoot },
      fetchImpl: makeBrowserFetch(),
      native,
    });

    await assert.rejects(
      () =>
        downloader({
          url: `${baseUrl}/watch/video1234567`,
          quality: '1080p',
          format: 'mp4',
          strictQuality: true,
        }),
      /Quality 1080p is not available.*480p/,
    );
  });

  it('falls back to the source format for default preferences', async () => {
    const downloader = createDownloader({
      config: { dataDir: tmpRoot },
      fetchImpl: makeBrowserFetch(),
      native,
    });

    const job = await downloader({
      url: `${baseUrl}/watch/video1234567`,
      quality: 'best',
      format: 'mp3',
    });
    assert.equal(job.format, 'mp4');
    await removeJobDir(job.outDir);
  });

  it('rejects an unavailable format when explicitly set', async () => {
    const downloader = createDownloader({
      config: { dataDir: tmpRoot },
      fetchImpl: makeBrowserFetch(),
      native,
    });

    await assert.rejects(
      () =>
        downloader({
          url: `${baseUrl}/watch/video1234567`,
          quality: 'best',
          format: 'mp3',
          strictFormat: true,
        }),
      /Format mp3 is not available.*mp4/,
    );
  });
});
