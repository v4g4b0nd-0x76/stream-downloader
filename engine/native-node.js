/**
 * Node adapter for the same Python native bridge used by the extension.
 *
 * It speaks the WebExtension native-messaging framing (4-byte little-endian
 * length + JSON) over stdin/stdout, so yt-dlp/spotDL command construction,
 * progress parsing, cancellation, cookies, and error hints stay in one place.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_HOST = (() => {
  try {
    return fileURLToPath(new URL('../scripts/ytdlp-host.py', import.meta.url));
  } catch {
    return path.resolve('scripts/ytdlp-host.py');
  }
})();
const DEFAULT_PYTHON =
  process.env.PYTHON ||
  process.env.PYTHON3 ||
  (process.platform === 'win32' ? 'python' : 'python3');

/**
 * @param {NodeJS.WritableStream} stream
 * @param {object} message
 */
function writeMessage(stream, message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  stream.write(Buffer.concat([header, body]));
}

/**
 * @param {NodeJS.ReadableStream} stream
 * @param {(msg: object) => void} onMessage
 * @param {(err: Error) => void} onError
 */
function readMessages(stream, onMessage, onError) {
  let buffer = Buffer.alloc(0);
  stream.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (buffer.length < 4 + length) return;
      const raw = buffer.subarray(4, 4 + length).toString('utf8');
      buffer = buffer.subarray(4 + length);
      try {
        onMessage(JSON.parse(raw));
      } catch (err) {
        onError(new Error(`Invalid native-host message: ${err.message}`));
      }
    }
  });
  stream.on('error', onError);
}

/**
 * Create a native bridge backed by scripts/ytdlp-host.py.
 *
 * @param {object} [options]
 * @param {string} [options.python]
 * @param {string} [options.hostScript]
 */
export function createNodeNativeBridge(options = {}) {
  const python = options.python || DEFAULT_PYTHON;
  const hostScript =
    options.hostScript || process.env.STREAM_SAVE_HOST || DEFAULT_HOST;

  /**
   * @param {object} payload
   * @param {object} [runOptions]
   * @param {(p: object) => void} [runOptions.onProgress]
   * @param {AbortSignal} [runOptions.signal]
   * @param {number} [runOptions.timeoutMs]
   * @returns {Promise<object>}
   */
  function run(payload, runOptions = {}) {
    const { onProgress, signal, timeoutMs = 0 } = runOptions;

    return new Promise((resolve, reject) => {
      let settled = false;
      let stderr = '';
      let timer = null;

      const proc = spawn(python, [hostScript], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env,
      });

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        timer = null;
      };

      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          if (payload.jobId) {
            writeMessage(proc.stdin, {
              action: 'cancel',
              jobId: payload.jobId,
            });
          }
        } catch {
          // host may already be gone
        }
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
        reject(err);
      };

      const finish = (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          proc.stdin.end();
        } catch {
          // ignore
        }
        resolve(result);
      };

      readMessages(
        proc.stdout,
        (msg) => {
          if (msg.type === 'progress') {
            onProgress?.(msg);
            return;
          }
          if (msg.type === 'done') {
            finish(msg);
            return;
          }
          if (msg.type === 'error') {
            fail(new Error(msg.error || 'Native host download failed'));
            return;
          }
          if (msg.type === 'cancelled') {
            fail(new Error('Download cancelled'));
            return;
          }
          if (msg.type === 'metadata' || msg.type === 'search' || msg.type === 'playlist') {
            finish(msg);
            return;
          }
          if (msg.action === 'check') {
            finish(msg);
          }
        },
        fail,
      );

      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      proc.on('error', (err) => {
        fail(
          new Error(
            `Could not start the native bridge (${python} ${hostScript}): ${err.message}`,
          ),
        );
      });

      proc.on('exit', (code, exitSignal) => {
        if (settled) return;
        const detail = stderr.trim();
        fail(
          new Error(
            detail ||
              `Native bridge exited with ${
                exitSignal ? `signal ${exitSignal}` : `code ${code}`
              }`,
          ),
        );
      });

      if (signal) {
        if (signal.aborted) {
          fail(new Error('Download cancelled'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            try {
              writeMessage(proc.stdin, {
                action: 'cancel',
                jobId: payload.jobId || '',
              });
            } catch {
              // ignore
            }
            setTimeout(() => {
              try {
                proc.kill('SIGTERM');
              } catch {
                // ignore
              }
            }, 500);
            fail(new Error('Download cancelled'));
          },
          { once: true },
        );
      }

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          fail(new Error(`Native bridge timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }

      try {
        writeMessage(proc.stdin, payload);
      } catch (err) {
        fail(err);
      }
    });
  }

  return {
    /**
     * @param {object} [opts]
     */
    check: (opts = {}) =>
      run({ action: 'check' }, { timeoutMs: 15_000, ...opts }),

    /**
     * @param {object} payload
     * @param {object} [opts]
     */
    download: (payload, opts = {}) =>
      run({ action: 'download', ...payload }, opts),

    /**
     * @param {object} payload
     * @param {object} [opts]
     */
    downloadSpotify: (payload, opts = {}) =>
      run({ action: 'spotify_download', ...payload }, opts),

    /**
     * Fetch YouTube metadata (title, duration, description, chapters).
     * @param {object} payload
     * @param {object} [opts]
     */
    metadata: (payload, opts = {}) =>
      run({ action: 'metadata', ...payload }, opts),

    /**
     * Search platform targets with yt-dlp's flat-playlist JSON.
     * @param {object} payload
     * @param {object} [opts]
     */
    search: (payload, opts = {}) =>
      run({ action: 'search', ...payload }, opts),

    /**
     * List playlist/mix entries via yt-dlp's flat-playlist JSON.
     * @param {object} payload
     * @param {object} [opts]
     */
    listPlaylist: (payload, opts = {}) =>
      run({ action: 'list_playlist', ...payload }, opts),
  };
}

export default createNodeNativeBridge;
