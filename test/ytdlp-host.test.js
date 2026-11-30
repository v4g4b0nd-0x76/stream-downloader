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

    const outDir = path.join(tmp, 'downloads');
    const payload = Buffer.from(
      JSON.stringify({
        action: 'download',
        jobId: 'playlist-job',
        url: 'https://www.youtube.com/playlist?list=PL123',
        format: 'mp4',
        quality: '720p',
        playlist: true,
        downloadPlaylist: true,
        outputDir: outDir,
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
    const dirIdx = args.indexOf('-P');
    assert.ok(dirIdx >= 0);
    assert.equal(args[dirIdx + 1], outDir);
    assert.ok(args.some((arg) => arg.includes('height<=720')));

    const progress = reader.messages.filter((m) => m.type === 'progress');
    assert.ok(progress.some((m) => m.itemIndex === 1 && m.itemCount === 2));
    assert.ok(progress.some((m) => m.itemIndex === 2 && m.percent === 99));

    assert.equal(done.count, 2);
    assert.deepEqual(done.filenames, ['First Song [01].mp4', 'Second Song [02].mp4']);
    assert.equal(done.filename, 'Second Song [02].mp4');
  });

  it('reports bytes, speed, ETA, fragments, and retries in progress events', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-progress-'));
    const fakeYtDlp = path.join(tmp, 'yt-dlp');
    fs.writeFileSync(
      fakeYtDlp,
      `#!/bin/sh
echo "[download] Destination: /tmp/Downloads/Track.mp4"
echo "[download]  42.5% of ~  1.34GiB at    5.61MiB/s ETA 03:45 (frag 12/345)"
echo "[download] Got error: timed out. Retrying (1/10)..."
echo "[download] 100% of 1.34GiB at 5.61MiB/s ETA 00:00 (frag 345/345)"
exit 0
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, YTDLP_BIN: fakeYtDlp },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'download',
        jobId: 'progress-job',
        url: 'https://www.youtube.com/watch?v=abc',
        format: 'mp4',
        quality: '720p',
        outputDir: path.join(tmp, 'downloads'),
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const done = await reader.waitFor((m) => m.type === 'done');
    proc.kill();

    const progress = reader.messages.filter((m) => m.type === 'progress');
    const mid = progress.find((m) => m.itemPercent === 42.5);
    assert.ok(mid, 'mid-download progress event');
    assert.equal(mid.percent, 42.5);
    assert.equal(mid.speedBps, 5882511);
    assert.equal(mid.etaSeconds, 225);
    assert.equal(mid.fragIndex, 12);
    assert.equal(mid.fragCount, 345);
    assert.ok(mid.total > 1_000_000_000);
    assert.ok(mid.loaded > 0 && mid.loaded < mid.total);

    const retry = progress.find((m) => m.phase === 'retry');
    assert.ok(retry, 'retry progress event');
    assert.match(retry.message, /Retrying/);

    const final = progress.find((m) => m.itemPercent === 100);
    assert.equal(final.fragIndex, 345);
    assert.equal(done.filename, 'Track.mp4');
  });

  it('reports ffmpeg section progress for chapter downloads', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-section-'));
    const fakeYtDlp = path.join(tmp, 'yt-dlp');
    fs.writeFileSync(
      fakeYtDlp,
      `#!/bin/sh
printf '%s\n' "$@" > "$(dirname "$0")/args.txt"
echo "[info] abc: Downloading 1 format(s): 251"
echo "[download] Destination: /tmp/Downloads/Track.mp3"
echo "[info] abc: Downloading 1 time ranges: 0.0-240.0"
printf 'size=     512kB time=00:01:00.00 bitrate=  78.8kbits/s speed=0.500x\\r'
printf 'size=    1024kB time=00:02:00.00 bitrate=  78.8kbits/s speed=0.500x\\r'
printf '\\n'
echo "[ExtractAudio] Destination: /tmp/Downloads/Track.mp3"
exit 0
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, YTDLP_BIN: fakeYtDlp },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'download',
        jobId: 'section-job',
        url: 'https://www.youtube.com/watch?v=abc',
        format: 'mp3',
        quality: '',
        sectionStart: 0,
        sectionEnd: 0,
        chapterTitle: 'Track',
        chapterIndex: 0,
        outputDir: path.join(tmp, 'downloads'),
        cookiesFromBrowser: 'firefox',
        playerClient: 'web_safari',
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const done = await reader.waitFor((m) => m.type === 'done');
    proc.kill();

    const progress = reader.messages.filter((m) => m.type === 'progress');
    const first = progress.find((m) => m.itemPercent === 25);
    const second = progress.find((m) => m.itemPercent === 50);
    assert.ok(first, 'quarter-way section progress');
    assert.equal(first.loaded, 512000);
    assert.equal(first.percent, 25);
    assert.equal(first.etaSeconds, 360);
    assert.ok(second, 'half-way section progress');
    assert.equal(second.loaded, 1024000);
    assert.ok(second.speedBps > 0, 'measured bytes per second');
    assert.equal(done.filename, 'Track.mp3');
    const args = fs.readFileSync(path.join(tmp, 'args.txt'), 'utf-8').split('\n');
    assert.ok(args.includes('--cookies-from-browser'));
    assert.ok(args.includes('firefox'));
    assert.ok(args.includes('--extractor-args'));
    assert.ok(args.includes('youtube:player_client=web_safari'));
  });

  it('downloads a Spotify playlist with spotDL and reports per-track progress', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-spotdl-'));
    const argsFile = path.join(tmp, 'args.txt');
    const fakeSpotDl = path.join(tmp, 'spotdl');
    fs.writeFileSync(
      fakeSpotDl,
      `#!/bin/sh
printf '%s\\n' "$@" > "$SPOTDL_ARGS_FILE"
echo "Processing query: https://open.spotify.com/playlist/test"
echo "First Song: Searching for song"
echo "First Song: Downloading"
echo "First Song: Done"
echo "1/2 complete"
echo "Second Song: Searching for song"
echo "Second Song: Downloading"
echo "Second Song: Done"
echo "2/2 complete"
echo 'Downloaded "Second Song": https://youtube.test/xyz'
exit 0
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        SPOTDL_BIN: fakeSpotDl,
        SPOTDL_ARGS_FILE: argsFile,
      },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'spotify_download',
        jobId: 'spotify-job',
        url: 'https://open.spotify.com/playlist/37i9dQZF1E8UXBoz02kGID',
        format: 'mp3',
        bitrate: '128k',
        userAuth: true,
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const done = await reader.waitFor((m) => m.type === 'done');
    proc.kill();

    const args = fs.readFileSync(argsFile, 'utf8').split('\n');
    assert.ok(args.includes('download'));
    assert.ok(args.includes('--user-auth'));
    assert.ok(args.includes('https://open.spotify.com/playlist/37i9dQZF1E8UXBoz02kGID'));
    assert.equal(args[args.indexOf('--format') + 1], 'mp3');
    assert.equal(args[args.indexOf('--bitrate') + 1], '128k');
    assert.ok(args.includes('--simple-tui'));
    assert.equal(
      args[args.indexOf('--output') + 1],
      '{title} [{list-position}].{output-ext}',
    );
    assert.equal(done.count, 2);
    assert.equal(done.filename, '2 tracks');

    const progress = reader.messages.filter((m) => m.type === 'progress');
    assert.ok(
      progress.some(
        (m) =>
          m.message === '1/2 tracks complete' && m.itemIndex === 1 && m.itemCount === 2,
      ),
    );
    assert.ok(
      progress.some(
        (m) =>
          m.message === 'Second Song · Downloading' &&
          m.itemIndex === 2 &&
          m.itemCount === 2,
      ),
    );
  });

  it('maps spotDL YouTube SSL failures to an actionable proxy error', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-spotdl-ssl-'));
    const fakeSpotDl = path.join(tmp, 'spotdl');
    fs.writeFileSync(
      fakeSpotDl,
      `#!/bin/sh
echo "Max retries exceeded with url: / (Caused by SSLError(SSLEOFError(8, '[SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred in violation of protocol')))"
exit 1
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        SPOTDL_BIN: fakeSpotDl,
      },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'spotify_download',
        jobId: 'spotify-ssl-job',
        url: 'https://open.spotify.com/playlist/37i9dQZF1DX6RSJAsEDz7H',
        format: 'mp3',
        bitrate: '128k',
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const error = await reader.waitFor((m) => m.type === 'error');
    proc.kill();

    assert.match(error.error, /Cannot reach YouTube/i);
    assert.match(error.error, /proxy/i);
    assert.match(error.error, /pysocks/i);
  });

  it('blocks 256k without a YouTube Music cookies file', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-spotdl-256-'));
    const fakeSpotDl = path.join(tmp, 'spotdl');
    fs.writeFileSync(fakeSpotDl, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, SPOTDL_BIN: fakeSpotDl },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'spotify_download',
        jobId: 'spotify-256-job',
        url: 'https://open.spotify.com/playlist/37i9dQZF1DX6RSJAsEDz7H',
        format: 'mp3',
        bitrate: '256k',
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const error = await reader.waitFor((m) => m.type === 'error');
    proc.kill();

    assert.match(error.error, /256 kbps/i);
    assert.match(error.error, /cookies/i);
    assert.match(error.error, /128 kbps/i);
  });

  it('maps private Spotify playlist 401 errors to an auth hint', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-spotdl-401-'));
    const fakeSpotDl = path.join(tmp, 'spotdl');
    fs.writeFileSync(
      fakeSpotDl,
      `#!/bin/sh
echo "Failed to fetch playlist (401): https://spclient.wg.spotify.com/playlist/v2/user/mohammad.qz/rootlist?decorate=revision"
exit 1
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, SPOTDL_BIN: fakeSpotDl },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'spotify_download',
        jobId: 'spotify-401-job',
        url: 'https://open.spotify.com/playlist/37i9dQZF1DX6RSJAsEDz7H',
        format: 'mp3',
        bitrate: '128k',
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const error = await reader.waitFor((m) => m.type === 'error');
    proc.kill();

    assert.match(error.error, /401/);
    assert.match(error.error, /private|public playlist|user auth/i);
  });

  it('downloads a timestamped chapter with an independent section file', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-chapter-'));
    const argsFile = path.join(tmp, 'args.txt');
    const outDir = path.join(tmp, 'downloads');
    const fakeYtDlp = path.join(tmp, 'yt-dlp');
    fs.writeFileSync(
      fakeYtDlp,
      `#!/bin/sh
printf '%s\\n' "$@" > "$YTDLP_ARGS_FILE"
echo "[download] Destination: /tmp/Downloads/Intro.mp4"
echo "[download] 100% of 1.00MiB at 1.00MiB/s ETA 00:00"
exit 0
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        YTDLP_BIN: fakeYtDlp,
        YTDLP_ARGS_FILE: argsFile,
      },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'download',
        jobId: 'chapter-job',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&start_radio=1',
        format: 'mp4',
        quality: '1080p',
        title: 'My Video',
        chapterTitle: 'Intro (1999)',
        sectionStart: 12,
        sectionEnd: 83,
        chapterIndex: 0,
        outputDir: outDir,
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const done = await reader.waitFor((m) => m.type === 'done');
    proc.kill();

    const args = fs.readFileSync(argsFile, 'utf8').split('\n');
    assert.ok(args.includes('--no-playlist'));
    assert.ok(args.includes('--download-sections'));
    assert.equal(args[args.indexOf('--download-sections') + 1], '*00:00:12-00:01:23');
    assert.ok(args.includes('-o'));
    assert.equal(args[args.indexOf('-o') + 1], 'Intro.%(ext)s');
    assert.ok(args.includes(outDir));
    assert.ok(args.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
    assert.equal(done.filename, 'Intro.mp4');
  });

  it('returns YouTube metadata and chapters for CLI chapter selection', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-meta-'));
    const fakeYtDlp = path.join(tmp, 'yt-dlp');
    fs.writeFileSync(
      fakeYtDlp,
      `#!/bin/sh
cat <<'JSON'
{"title":"Chaptered Video","duration":300,"description":"0:00 Intro\\n1:40 Middle","formats":[{"ext":"mp4"}],"chapters":[{"start_time":0,"end_time":100,"title":"Intro"},{"start_time":100,"end_time":300,"title":"Middle"}]}
JSON
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, YTDLP_BIN: fakeYtDlp },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'metadata',
        jobId: 'meta-job',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const meta = await reader.waitFor((m) => m.type === 'metadata');
    proc.kill();

    assert.equal(meta.title, 'Chaptered Video');
    assert.equal(meta.duration, 300);
    assert.equal(meta.formatCount, 1);
    assert.ok(Array.isArray(meta.formats));
    assert.equal(meta.formats.length, 1);
    assert.equal(meta.formats[0].ext, 'mp4');
    assert.equal(meta.chapters.length, 2);
    assert.equal(meta.chapters[0].title, 'Intro');
    assert.equal(meta.chapters[1].start, 100);
  });

  it('searches platform targets and returns flat-playlist results', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-search-'));
    const argsFile = path.join(tmp, 'args.txt');
    const fakeYtDlp = path.join(tmp, 'yt-dlp');
    fs.writeFileSync(
      fakeYtDlp,
      `#!/bin/sh
printf '%s\\n' "$@" > "$YTDLP_ARGS_FILE"
cat <<'JSON'
{"_type":"playlist","entries":[{"id":"abc","title":"Song A","duration":123,"url":"https://www.youtube.com/watch?v=abc","ie_key":"Youtube"},{"id":"def","title":"Song B","duration":45,"url":"https://www.youtube.com/watch?v=def"}]}
JSON
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        YTDLP_BIN: fakeYtDlp,
        YTDLP_ARGS_FILE: argsFile,
      },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'search',
        jobId: 'search-job',
        query: 'song',
        limit: 2,
        targets: [
          { id: 'youtube', label: 'YouTube', url: 'ytsearch2:song' },
        ],
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const res = await reader.waitFor((m) => m.type === 'search');
    proc.kill();

    assert.equal(res.ok, true);
    assert.equal(res.results.length, 2);
    assert.equal(res.results[0].source, 'youtube');
    assert.equal(res.results[0].sourceLabel, 'YouTube');
    assert.equal(res.results[0].title, 'Song A');
    assert.ok(res.results[0].url.includes('youtube.com/watch'));

    const args = fs.readFileSync(argsFile, 'utf8').split('\n');
    assert.ok(args.includes('--flat-playlist'));
    assert.ok(args.includes('ytsearch2:song'));
  });

  it('uses an explicit format id for platform downloads', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-save-format-'));
    const argsFile = path.join(tmp, 'args.txt');
    const fakeYtDlp = path.join(tmp, 'yt-dlp');
    fs.writeFileSync(
      fakeYtDlp,
      `#!/bin/sh
printf '%s\\n' "$@" > "$YTDLP_ARGS_FILE"
echo "[download] Destination: /tmp/Downloads/Clip.mp4"
echo "[download] 100% of 1.00MiB at 1.00MiB/s ETA 00:00"
exit 0
`,
      { mode: 0o755 },
    );

    const proc = spawn('python3', [hostScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        YTDLP_BIN: fakeYtDlp,
        YTDLP_ARGS_FILE: argsFile,
      },
    });
    const reader = createMessageReader(proc);

    const payload = Buffer.from(
      JSON.stringify({
        action: 'download',
        jobId: 'format-job',
        url: 'https://vimeo.com/123',
        format: 'mp4',
        formatId: '137+140',
        outputDir: path.join(tmp, 'downloads'),
      }),
      'utf-8',
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    proc.stdin.write(Buffer.concat([header, payload]));

    const done = await reader.waitFor((m) => m.type === 'done');
    proc.kill();

    const args = fs.readFileSync(argsFile, 'utf8').split('\n');
    assert.equal(args[args.indexOf('-f') + 1], '137+140');
    assert.equal(args[args.indexOf('--merge-output-format') + 1], 'mp4');
    assert.equal(done.filename, 'Clip.mp4');
  });
});
