import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hostScript = path.resolve(__dirname, '../scripts/ytdlp-host.py');

function createMessageReader(proc) {
  let buf = Buffer.alloc(0);
  const messages = [];
  const waiters = [];

  proc.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf-8'));
      buf = buf.subarray(4 + len);
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].predicate(msg)) {
          const [waiter] = waiters.splice(i, 1);
          waiter.resolve(msg);
        }
      }
    }
  });

  return {
    messages,
    waitFor(predicate, timeoutMs = 5000) {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Timeout waiting for native host message')),
          timeoutMs,
        );
        waiters.push({
          predicate,
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
      });
    },
  };
}

describe('ytdlp native messaging host', () => {
  it('responds to check action over stdio length-prefixed protocol', async () => {
    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });

    const payload = Buffer.from(JSON.stringify({ action: 'check' }), 'utf-8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);

    proc.stdin.write(Buffer.concat([header, payload]));

    const response = await new Promise((resolve, reject) => {
      let buf = Buffer.alloc(0);
      const timer = setTimeout(() => reject(new Error('Timeout waiting for native host')), 5000);
      proc.stdout.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= 4) {
          const msgLen = buf.readUInt32LE(0);
          if (buf.length >= 4 + msgLen) {
            clearTimeout(timer);
            const jsonBytes = buf.subarray(4, 4 + msgLen);
            resolve(JSON.parse(jsonBytes.toString('utf-8')));
            proc.kill();
          }
        }
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    assert.equal(response.ok, true);
    assert.equal(typeof response.available, 'boolean');
    if (response.available) {
      assert.ok(response.ytdlp);
      assert.ok(response.version);
    }
  });

  it('correctly matches ffmpeg merge and audio extraction destination lines', async () => {
    const testPy = String.raw`
import re
dest_re = re.compile(r'(?:Destination:\s+|Merging formats into\s+["\']?|Correcting container in\s+["\']?)(.+?)(?:["\']?$|\s*\()')

line1 = '[Merger] Merging formats into "/Users/user/Downloads/Epic Video.mp4"'
line2 = '[ExtractAudio] Destination: /Users/user/Downloads/Epic Audio.mp3'
line3 = '[FixupM4a] Correcting container in "/Users/user/Downloads/Song.m4a"'
line4 = '[download] Destination: /Users/user/Downloads/temp.f137.mp4'

m1 = dest_re.search(line1)
m2 = dest_re.search(line2)
m3 = dest_re.search(line3)
m4 = dest_re.search(line4)

assert m1 and m1.group(1).strip('"\'') == '/Users/user/Downloads/Epic Video.mp4', f"Failed m1: {m1}"
assert m2 and m2.group(1).strip('"\'') == '/Users/user/Downloads/Epic Audio.mp3', f"Failed m2: {m2}"
assert m3 and m3.group(1).strip('"\'') == '/Users/user/Downloads/Song.m4a', f"Failed m3: {m3}"
assert m4 and m4.group(1).strip('"\'') == '/Users/user/Downloads/temp.f137.mp4', f"Failed m4: {m4}"
print("regex_ok")
`;
    const res = await new Promise((resolve, reject) => {
      const proc = spawn('python3', ['-c', testPy]);
      let out = '';
      proc.stdout.on('data', (d) => (out += d.toString()));
      proc.stderr.on('data', (d) => (out += d.toString()));
      proc.on('close', (code) => {
        if (code === 0 && out.includes('regex_ok')) resolve(true);
        else reject(new Error(`Python test failed: ${out}`));
      });
    });
    assert.equal(res, true);
  });

  it('uses the playlist output template and reports item progress/files', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-ytdlp-'));
    const argsFile = path.join(tmp, 'args.txt');
    const fakeYtDlp = path.join(tmp, 'yt-dlp');
    fs.writeFileSync(
      fakeYtDlp,
      `#!/bin/sh
printf '%s\\n' "$@" > "$YTDLP_ARGS_FILE"
echo "[download] Downloading item 1 of 2"
echo "[download] Destination: /tmp/Downloads/First Song [01].mp4"
echo "[download]  50.0% of ~ 10.00MiB at 1.00MiB/s ETA 00:05"
echo "[download] Downloading item 2 of 2"
echo "[download] Destination: /tmp/Downloads/Second Song [02].mp4"
echo "[download] 100.0% of 5.00MiB at 1.00MiB/s ETA 00:00"
exit 0
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        PATH: `${tmp}:${process.env.PATH || ''}`,
        YTDLP_BIN: fakeYtDlp,
        YTDLP_ARGS_FILE: argsFile,
      },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'download',
        jobId: 'playlist-job',
        url: 'https://www.youtube.com/playlist?list=PL123',
        format: 'mp4',
        quality: '720p',
        playlist: true,
        downloadPlaylist: true,
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const done = await reader.waitFor((m) => m.type === 'done');
    proc.kill();

    const args = fs.readFileSync(argsFile, 'utf8').split('\n');
    assert.ok(args.includes('--yes-playlist'));
    assert.ok(args.includes('--force-overwrites'));
    assert.ok(args.includes('https://www.youtube.com/playlist?list=PL123'));
    const outIdx = args.indexOf('-o');
    assert.ok(outIdx >= 0);
    assert.equal(args[outIdx + 1], '%(title)s [%(playlist_index)02d].%(ext)s');
    assert.ok(args.some((arg) => arg.includes('height<=720')));

    const progress = reader.messages.filter((m) => m.type === 'progress');
    assert.ok(progress.some((m) => m.itemIndex === 1 && m.itemCount === 2));
    assert.ok(progress.some((m) => m.itemIndex === 2 && m.percent === 99));

    assert.equal(done.count, 2);
    assert.deepEqual(done.filenames, ['First Song [01].mp4', 'Second Song [02].mp4']);
    assert.equal(done.filename, 'Second Song [02].mp4');
  });
});
