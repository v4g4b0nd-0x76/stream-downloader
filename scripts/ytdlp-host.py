#!/usr/bin/env python3
"""
Stream Save — Native Messaging Host for yt-dlp
Communicates with the Chrome extension via standard input/output length-prefixed JSON.
"""

import sys
import os
import json
import struct
import subprocess
import shutil
import re
import signal
import time
import threading
from pathlib import Path

def log_debug(msg):
    try:
        with open("/tmp/stream_save_debug.log", "a") as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] [py] {msg}\n")
    except Exception:
        pass

log_debug(f"Process started (PID: {os.getpid()}) with argv: {sys.argv}")

# Ensure standard Homebrew and local binary paths are present in PATH for GUI browser environments
extra_paths = ["/opt/homebrew/bin", "/usr/local/bin", os.path.expanduser("~/.local/bin")]
current_path = os.environ.get("PATH", "")
os.environ["PATH"] = ":".join(p for p in extra_paths if os.path.isdir(p)) + (f":{current_path}" if current_path else "")
os.environ["PYTHONUNBUFFERED"] = "1"

# Track active subprocesses: jobId -> Popen
active_processes = {}
active_lock = threading.Lock()
send_lock = threading.Lock()

def find_executable(name):
    # Common locations on macOS / Linux
    candidates = [
        shutil.which(name),
        f"/opt/homebrew/bin/{name}",
        f"/usr/local/bin/{name}",
        os.path.expanduser(f"~/.local/bin/{name}"),
        f"/usr/bin/{name}",
    ]
    for c in candidates:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return None

def resolve_ytdlp():
    override = os.environ.get("YTDLP_BIN", "").strip()
    if override and os.path.isfile(override) and os.access(override, os.X_OK):
        return override
    return find_executable('yt-dlp') or find_executable('youtube-dl')

def send_message(msg):
    with send_lock:
        try:
            data = json.dumps(msg).encode('utf-8')
            packet = struct.pack('<I', len(data)) + data
            log_debug(f"Sending message ({len(data)} bytes): {msg.get('action') or msg.get('type')}")
            sys.stdout.buffer.write(packet)
            sys.stdout.buffer.flush()
        except Exception as e:
            log_debug(f"send_message error: {e}")

def read_exact(n):
    data = bytearray()
    while len(data) < n:
        chunk = sys.stdin.buffer.read(n - len(data))
        if not chunk:
            return None
        data.extend(chunk)
    return bytes(data)

def read_message():
    raw_length = read_exact(4)
    if not raw_length:
        log_debug("read_message: stdin reached EOF")
        return None
    msg_length = struct.unpack('<I', raw_length)[0]
    log_debug(f"read_message: incoming length {msg_length}")
    raw_data = read_exact(msg_length)
    if not raw_data:
        log_debug("read_message: failed to read complete payload")
        return None
    parsed = json.loads(raw_data.decode('utf-8'))
    log_debug(f"read_message: received {parsed.get('action') or parsed.get('type')}")
    return parsed

cached_version = None

def handle_check():
    global cached_version
    ytdlp_bin = resolve_ytdlp()
    ffmpeg_bin = find_executable('ffmpeg')
    if ytdlp_bin and cached_version is None:
        try:
            res = subprocess.run([ytdlp_bin, '--version', '--no-config'], capture_output=True, text=True, timeout=2)
            cached_version = res.stdout.strip()
        except Exception as e:
            log_debug(f"version check error: {e}")
            cached_version = "ready"
    return {
        'ok': True,
        'available': bool(ytdlp_bin),
        'path': ytdlp_bin or '',
        'ytdlp': ytdlp_bin or '',
        'version': cached_version or '',
        'ffmpeg': bool(ffmpeg_bin),
        'ffmpegPath': ffmpeg_bin or '',
    }

def handle_download(payload):
    job_id = payload.get('jobId', '')
    url = payload.get('url', '').strip()
    target_format = (payload.get('format') or 'auto').lower()
    quality = (payload.get('quality') or '').strip()
    proxy = (payload.get('proxy') or '').strip()

    ytdlp_bin = resolve_ytdlp()
    if not ytdlp_bin:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': 'yt-dlp executable not found in PATH or /opt/homebrew/bin',
        })
        return

    # Default download folder: ~/Downloads
    download_dir = os.path.expanduser('~/Downloads')
    os.makedirs(download_dir, exist_ok=True)

    is_playlist = bool(payload.get('playlist', False))
    download_playlist = is_playlist or bool(payload.get('downloadPlaylist', False))
    if download_playlist and not is_playlist:
        try:
            from urllib.parse import urlparse, parse_qs
            is_playlist = bool(parse_qs(urlparse(url).query).get('list'))
        except Exception:
            is_playlist = False
    output_template = (
        '%(title)s [%(playlist_index)02d].%(ext)s'
        if is_playlist
        else '%(title)s.%(ext)s'
    )
    cmd = [
        ytdlp_bin,
        '--newline',
        '--no-colors',
        '--force-overwrites',
        '-P',
        download_dir,
        '-o',
        output_template,
    ]

    if not download_playlist:
        cmd.append('--no-playlist')
        if 'youtube.com' in url or 'youtu.be' in url:
            try:
                from urllib.parse import urlparse, parse_qs, urlencode, urlunparse
                parsed = urlparse(url)
                qs = parse_qs(parsed.query)
                if 'v' in qs:
                    clean_query = urlencode({'v': qs['v'][0]})
                    url = urlunparse((parsed.scheme, parsed.netloc, parsed.path, parsed.params, clean_query, ''))
            except Exception as e:
                log_debug(f"url clean error: {e}")
    else:
        cmd.append('--yes-playlist')

    if proxy:
        cmd.extend(['--proxy', proxy])

    ffmpeg_bin = find_executable('ffmpeg')
    if ffmpeg_bin:
        cmd.extend(['--ffmpeg-location', os.path.dirname(ffmpeg_bin)])

    is_audio = target_format == 'mp3' or target_format == 'm4a' or quality == 'best_audio' or 'audio' in quality.lower()

    if is_audio:
        audio_fmt = 'mp3' if target_format == 'mp3' or target_format == 'auto' else target_format
        cmd.extend(['-x', '--audio-format', audio_fmt, '--audio-quality', '0'])
    else:
        # Quality filter
        height_match = re.search(r'(\d{3,4})p', quality)
        if height_match:
            max_h = height_match.group(1)
            fmt = f"bv*[height<={max_h}][ext=mp4]+ba*[ext=m4a]/b[height<={max_h}][ext=mp4]/bv*[height<={max_h}]+ba/b[height<={max_h}]/best"
        else:
            fmt = "bv*[ext=mp4]+ba*[ext=m4a]/b[ext=mp4]/bv*+ba/b"
        cmd.extend(['-f', fmt, '--merge-output-format', 'mp4'])

    cmd.append(url)

    try:
        proc_env = os.environ.copy()
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=proc_env,
            preexec_fn=os.setsid if hasattr(os, 'setsid') else None,
        )
        if job_id:
            with active_lock:
                active_processes[job_id] = proc

        dest_filename = ""
        output_lines = []
        final_files = []
        item_candidates = []
        item_index = 0
        item_count = 0
        item_title = ''

        progress_re = re.compile(r'\[download\]\s+(\d+\.?\d*)%\s+of\s+~?\s*(\S+)(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?')
        dest_re = re.compile(r'(?:Destination:\s+|Merging formats into\s+["\']?|Correcting container in\s+["\']?)(.+?)(?:["\']?$|\s*\()')
        already_re = re.compile(r'\[download\]\s+(.+)\s+has already been downloaded')
        item_re = re.compile(r'\[download\]\s+Downloading item\s+(\d+)\s+of\s+(\d+)')
        info_re = re.compile(r'\[info\]\s+(.+?):\s+Downloading \d+ format')

        def is_temp_filename(name):
            return bool(re.search(r'\.f\d+\.', name))

        def flush_item():
            if not item_candidates:
                return
            finals = [n for n in item_candidates if not is_temp_filename(n)]
            chosen = finals[-1] if finals else item_candidates[-1]
            if chosen and chosen not in final_files:
                final_files.append(chosen)
            item_candidates.clear()

        def item_progress_percent(pct):
            if item_count > 0:
                overall = ((max(item_index, 1) - 1) + (pct / 100.0)) / item_count * 100.0
                return round(min(99.0, overall), 1)
            return round(pct, 1)

        for line in proc.stdout:
            line_str = line.strip()
            if not line_str:
                continue
            output_lines.append(line_str)

            m_item = item_re.search(line_str)
            if m_item:
                flush_item()
                item_index = int(m_item.group(1))
                item_count = int(m_item.group(2))
                item_title = ''
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': round(((item_index - 1) / item_count) * 100.0, 1) if item_count else 0,
                    'message': f"Downloading item {item_index} of {item_count}…",
                    'phase': 'downloading',
                    'itemIndex': item_index,
                    'itemCount': item_count,
                })
                continue

            m_info = info_re.search(line_str)
            if m_info:
                item_title = m_info.group(1).strip()

            # Check if line is destination filepath from --print or direct path
            if (line_str.startswith(download_dir) or os.path.isabs(line_str)) and os.path.isfile(line_str):
                name = os.path.basename(line_str)
                dest_filename = name
                if name not in item_candidates:
                    item_candidates.append(name)

            # Check destination filename
            m_dest = dest_re.search(line_str)
            if m_dest:
                name = os.path.basename(m_dest.group(1).strip().strip('"\''))
                dest_filename = name
                if name not in item_candidates:
                    item_candidates.append(name)
            m_already = already_re.search(line_str)
            if m_already:
                name = os.path.basename(m_already.group(1).strip().strip('"\''))
                dest_filename = name
                if name not in item_candidates:
                    item_candidates.append(name)

            # Check progress
            m_prog = progress_re.search(line_str)
            if m_prog:
                pct = float(m_prog.group(1))
                size_str = m_prog.group(2) or ''
                speed_str = m_prog.group(3) or ''
                eta_str = m_prog.group(4) or ''
                msg_parts = []
                if item_count:
                    msg_parts.append(f"Item {item_index}/{item_count}")
                msg_parts.append(f"{pct:.1f}%")
                if size_str: msg_parts.append(f"of {size_str}")
                if speed_str: msg_parts.append(f"at {speed_str}")
                if eta_str: msg_parts.append(f"ETA {eta_str}")
                if item_title: msg_parts.append(f"· {item_title}")

                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': item_progress_percent(pct),
                    'message': " ".join(msg_parts),
                    'phase': 'downloading',
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                })
            elif '[ExtractAudio]' in line_str or '[ffmpeg]' in line_str:
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': round(min(99.0, (item_index / item_count) * 100.0), 1) if item_count else 98,
                    'message': 'Converting audio with ffmpeg…',
                    'phase': 'saving',
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                })
            elif '[Merger]' in line_str:
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': round(min(99.0, (item_index / item_count) * 100.0), 1) if item_count else 98,
                    'message': 'Merging video and audio…',
                    'phase': 'saving',
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                })

        flush_item()
        proc.wait()
        ret = proc.returncode

        with active_lock:
            active_processes.pop(job_id, None)

        if ret == 0:
            if not final_files and dest_filename:
                final_files.append(dest_filename)
            final_name = final_files[-1] if final_files else ('audio.mp3' if is_audio else 'video.mp4')
            final_path = os.path.join(download_dir, final_name)
            if not os.path.isfile(final_path):
                alt_ext = 'mp3' if is_audio else 'mp4'
                base_stem = re.sub(r'\.(f\d+|\w+)$', '', final_name)
                candidate = os.path.join(download_dir, f"{base_stem}.{alt_ext}")
                if os.path.isfile(candidate):
                    final_name = f"{base_stem}.{alt_ext}"
                    final_path = candidate
                    if final_files:
                        final_files[-1] = final_name
                    else:
                        final_files.append(final_name)

            send_message({
                'type': 'done',
                'jobId': job_id,
                'ok': True,
                'filename': final_name,
                'filenames': final_files,
                'count': len(final_files),
                'isPlaylist': is_playlist,
                'path': final_path,
            })
        else:
            err_msg = next((l for l in reversed(output_lines) if 'error' in l.lower()), '') or (output_lines[-1] if output_lines else f"yt-dlp exited with error code {ret}")
            send_message({
                'type': 'error',
                'jobId': job_id,
                'ok': False,
                'error': err_msg,
            })

    except Exception as e:
        with active_lock:
            active_processes.pop(job_id, None)
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': str(e),
        })

def handle_cancel(payload):
    job_id = payload.get('jobId', '')
    with active_lock:
        proc = active_processes.get(job_id)
    if proc:
        try:
            if hasattr(os, 'killpg'):
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            else:
                proc.terminate()
        except Exception:
            pass
        finally:
            with active_lock:
                active_processes.pop(job_id, None)
    send_message({'type': 'cancelled', 'jobId': job_id, 'ok': True})

def main():
    log_debug("main() loop started")
    while True:
        try:
            msg = read_message()
            if msg is None:
                log_debug("main() loop broke (msg is None)")
                break

            action = msg.get('action') or msg.get('type')
            log_debug(f"handling action: {action}")
            if action == 'check' or action == 'ping':
                send_message({'action': 'check', **handle_check()})
            elif action == 'download':
                t = threading.Thread(target=handle_download, args=(msg,), daemon=True)
                t.start()
            elif action == 'cancel':
                handle_cancel(msg)
            else:
                send_message({'ok': False, 'error': f"Unknown action: {action}"})
        except Exception as e:
            log_debug(f"main() loop exception: {e}")
            send_message({'ok': False, 'error': str(e)})
    log_debug("main() loop finished, process terminating")

if __name__ == '__main__':
    main()
