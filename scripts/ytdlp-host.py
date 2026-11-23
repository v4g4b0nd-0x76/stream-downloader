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

def resolve_spotdl():
    override = os.environ.get("SPOTDL_BIN", "").strip()
    if override and os.path.isfile(override) and os.access(override, os.X_OK):
        return override
    return find_executable('spotdl')

cached_spotdl_version = None

def get_spotdl_version(spotdl_bin):
    global cached_spotdl_version
    if cached_spotdl_version is not None:
        return cached_spotdl_version
    try:
        res = subprocess.run(
            [spotdl_bin, '--version'],
            capture_output=True,
            text=True,
            timeout=3,
        )
        cached_spotdl_version = (res.stdout or res.stderr).strip()
    except Exception as e:
        log_debug(f"spotdl version check error: {e}")
        cached_spotdl_version = 'ready'
    return cached_spotdl_version

def resolve_download_dir(payload):
    raw = (payload.get('outputDir') or '').strip()
    target = os.path.abspath(os.path.expanduser(raw or '~/Downloads'))
    if os.path.exists(target) and not os.path.isdir(target):
        raise ValueError(f"outputDir is not a directory: {target}")
    os.makedirs(target, exist_ok=True)
    return target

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

def ytdlp_config_warnings():
    candidates = [os.path.expanduser('~/.config/yt-dlp/config')]
    if os.name == 'nt':
        appdata = os.environ.get('APPDATA', '')
        if appdata:
            candidates.insert(0, os.path.join(appdata, 'yt-dlp', 'config'))
    for config_path in candidates:
        if not os.path.isfile(config_path):
            continue
        try:
            with open(config_path, 'r', encoding='utf-8', errors='replace') as fh:
                lines = fh.read().splitlines()
        except Exception:
            continue
        warnings = []
        for line in lines:
            stripped = line.strip()
            if not stripped or stripped.startswith('#'):
                continue
            match = re.match(r'^--cookies?(?:-file)?(?:=|\s+)(.+)$', stripped)
            if not match:
                continue
            cookie_path = os.path.expanduser(match.group(1).strip().strip('"\''))
            if 'YOUR_USERNAME' in cookie_path or not os.path.isfile(cookie_path):
                warnings.append(
                    f'yt-dlp config {config_path} references a missing cookies file: '
                    f'{cookie_path}. Fix that path or remove the --cookies line.'
                )
        return warnings
    return []


def handle_check():
    global cached_version
    ytdlp_bin = resolve_ytdlp()
    spotdl_bin = resolve_spotdl()
    ffmpeg_bin = find_executable('ffmpeg')
    if ytdlp_bin and cached_version is None:
        try:
            res = subprocess.run([ytdlp_bin, '--version', '--no-config'], capture_output=True, text=True, timeout=2)
            cached_version = res.stdout.strip()
        except Exception as e:
            log_debug(f"version check error: {e}")
            cached_version = "ready"
    spotdl_version = get_spotdl_version(spotdl_bin) if spotdl_bin else ''
    return {
        'ok': True,
        'available': bool(ytdlp_bin),
        'path': ytdlp_bin or '',
        'ytdlp': ytdlp_bin or '',
        'version': cached_version or '',
        'ffmpeg': bool(ffmpeg_bin),
        'ffmpegPath': ffmpeg_bin or '',
        'spotdl': bool(spotdl_bin),
        'spotdlPath': spotdl_bin or '',
        'spotdlVersion': spotdl_version or '',
        'ytdlpWarnings': ytdlp_config_warnings(),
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

    try:
        download_dir = resolve_download_dir(payload)
    except Exception as e:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': str(e),
        })
        return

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

SPOTIFY_FORMATS = {'mp3', 'm4a', 'opus', 'flac', 'ogg', 'wav'}
SPOTIFY_BITRATES = {
    'auto', 'disable', '8k', '16k', '24k', '32k', '40k', '48k', '64k', '80k',
    '96k', '112k', '128k', '160k', '192k', '224k', '256k', '320k',
}

def spotify_type_from_url(url):
    match = re.search(r'/(track|album|playlist|artist)/', url or '')
    return match.group(1) if match else 'track'

def network_error_hint(text):
    lowered = (text or '').lower()
    markers = (
        'ssl',
        'ssleoferror',
        'max retries exceeded',
        'exceeded with url',
        'connection',
        'timed out',
        'timeout',
        'failed to establish',
        'name resolution',
        'nodename nor servname',
        'network is unreachable',
    )
    return any(marker in lowered for marker in markers)

SPOTIFY_OFFLINE_HINT = (
    'Cannot reach YouTube/YouTube Music from the native host. '
    'spotDL needs YouTube access to match audio. Enable a proxy that can reach '
    'YouTube in Settings -> Network (or use a system VPN), then retry. '
    'For a SOCKS5 proxy, run "pipx inject spotdl pysocks" first.'
)

SPOTIFY_PREMIUM_HINT = (
    '256 kbps needs a valid YouTube Music Premium cookies file. '
    'Set it in Settings -> Native bridge, or choose 128 kbps. '
    'If YouTube is blocked, also enable a proxy in Settings -> Network.'
)

SPOTIFY_AUTH_HINT = (
    'Spotify refused this playlist (401). It is private or tied to your Spotify '
    'account. Enable "Use Spotify account for private playlists" in Settings -> '
    'Native bridge, complete the Spotify login prompt, and retry. Or use a public '
    'playlist URL.'
)

def spotify_auth_error_hint(text):
    lowered = (text or '').lower()
    markers = ('401', 'unauthorized', 'rootlist', 'failed to fetch playlist')
    return any(marker in lowered for marker in markers)

def handle_spotify_download(payload):
    job_id = payload.get('jobId', '')
    url = (payload.get('url') or '').strip()
    fmt = (payload.get('format') or 'mp3').lower()
    if fmt not in SPOTIFY_FORMATS:
        fmt = 'mp3'
    bitrate = (payload.get('bitrate') or '128k').strip().lower()
    if bitrate not in SPOTIFY_BITRATES:
        bitrate = '128k'
    if fmt == 'flac':
        bitrate = 'auto'

    cookie_file = os.path.expanduser((payload.get('cookieFile') or '').strip())
    cookie_ok = bool(cookie_file and os.path.isfile(cookie_file))
    if bitrate == '256k' and not cookie_ok:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': SPOTIFY_PREMIUM_HINT,
        })
        return

    try:
        threads = str(max(1, min(16, int(payload.get('threads') or 4))))
    except Exception:
        threads = '4'

    spotdl_bin = resolve_spotdl()
    if not spotdl_bin:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': 'spotDL executable not found. Install it with "pipx install spotdl" and reconnect the native host.',
        })
        return

    try:
        download_dir = resolve_download_dir(payload)
    except Exception as e:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': str(e),
        })
        return
    spotify_type = spotify_type_from_url(url)
    output_template = (
        '{title} [{list-position}].{output-ext}'
        if spotify_type == 'playlist'
        else '{artists} - {title}.{output-ext}'
    )

    cmd = [
        spotdl_bin,
        'download',
        url,
        '--format',
        fmt,
        '--bitrate',
        bitrate,
        '--threads',
        threads,
        '--output',
        output_template,
        '--simple-tui',
        '--log-level',
        'INFO',
        '--print-errors',
        '--overwrite',
        'skip',
    ]

    ffmpeg_bin = find_executable('ffmpeg')
    if ffmpeg_bin:
        cmd.extend(['--ffmpeg', ffmpeg_bin])

    proxy = (payload.get('proxy') or '').strip()
    if proxy:
        cmd.extend(['--proxy', proxy])

    if cookie_ok:
        cmd.extend(['--cookie-file', cookie_file])

    if payload.get('userAuth'):
        cmd.append('--user-auth')

    try:
        proc_env = os.environ.copy()
        proc_env['NO_COLOR'] = '1'
        proc_env['PYTHONUNBUFFERED'] = '1'
        if proxy:
            # spotDL uses requests for YouTube Music metadata as well as yt-dlp;
            # env vars make the proxy apply to both paths.
            proc_env['HTTP_PROXY'] = proxy
            proc_env['HTTPS_PROXY'] = proxy
            proc_env['ALL_PROXY'] = proxy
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

        output_lines = []
        completed = 0
        total = 0
        last_song = ''

        ansi_re = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
        complete_re = re.compile(r'^(\d+)\s*/\s*(\d+)\s+complete$')
        phase_re = re.compile(
            r'^(.+?):\s+(Searching for song|Getting audio meta|Downloading|'
            r'Converting|Embedding metadata|Done|Error)$'
        )
        downloaded_re = re.compile(r'^Downloaded\s+"(.+?)":')

        for line in proc.stdout:
            line_str = ansi_re.sub('', line.strip()).strip()
            line_str = re.sub(r'^(?:INFO|DEBUG|WARNING|ERROR|MATCH):\s*', '', line_str)
            if not line_str:
                continue
            output_lines.append(line_str)

            lowered_line = line_str.lower()
            if any(
                token in lowered_line
                for token in (
                    'user auth',
                    'login',
                    'log in',
                    'authorize',
                    'sign in',
                    'open the following',
                )
            ):
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': 0,
                    'message': 'Spotify login required — complete the prompt in your browser',
                    'phase': 'inspect',
                })
                continue

            if line_str.startswith('Processing query:'):
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': 0,
                    'message': 'Resolving Spotify metadata…',
                    'phase': 'inspect',
                })
                continue

            m_complete = complete_re.match(line_str)
            if m_complete:
                completed = int(m_complete.group(1))
                total = int(m_complete.group(2))
                percent = round((completed / total) * 100, 1) if total else 0
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': percent,
                    'message': f"{completed}/{total} tracks complete",
                    'phase': 'downloading',
                    'itemIndex': completed,
                    'itemCount': total,
                })
                continue

            m_phase = phase_re.match(line_str)
            if m_phase:
                song = m_phase.group(1).strip()
                phase_name = m_phase.group(2)
                if phase_name == 'Downloading':
                    last_song = song
                percent = round((completed / total) * 100, 1) if total else 0
                item_index = min(completed + 1, total) if total else 0
                out_phase = (
                    'saving'
                    if phase_name in ('Converting', 'Embedding metadata', 'Done')
                    else 'downloading'
                )
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': percent,
                    'message': f"{song} · {phase_name}",
                    'phase': out_phase,
                    'itemIndex': item_index,
                    'itemCount': total or None,
                })
                continue

            m_downloaded = downloaded_re.match(line_str)
            if m_downloaded:
                last_song = m_downloaded.group(1).strip()

        proc.wait()
        ret = proc.returncode

        with active_lock:
            active_processes.pop(job_id, None)

        if ret == 0:
            if completed == 0:
                recent = output_lines[-40:]
                if spotify_auth_error_hint('\n'.join(recent)):
                    send_message({
                        'type': 'error',
                        'jobId': job_id,
                        'ok': False,
                        'error': SPOTIFY_AUTH_HINT,
                    })
                    return
                if any(network_error_hint(line) for line in recent):
                    send_message({
                        'type': 'error',
                        'jobId': job_id,
                        'ok': False,
                        'error': (
                            SPOTIFY_PREMIUM_HINT
                            if bitrate == '256k'
                            else SPOTIFY_OFFLINE_HINT
                        ),
                    })
                    return
            count = completed or total or 1
            final_name = (
                f"{count} tracks" if count > 1 else f"{last_song or 'track'}.{fmt}"
            )
            send_message({
                'type': 'done',
                'jobId': job_id,
                'ok': True,
                'filename': final_name,
                'filenames': [],
                'count': count,
                'isPlaylist': spotify_type in ('playlist', 'album', 'artist'),
                'path': download_dir,
            })
        else:
            err_msg = next(
                (l for l in reversed(output_lines) if 'error' in l.lower()),
                '',
            ) or (
                output_lines[-1]
                if output_lines
                else f"spotDL exited with error code {ret}"
            )
            recent = output_lines[-40:]
            has_network_error = network_error_hint(err_msg) or any(
                network_error_hint(line) for line in recent
            )
            if spotify_auth_error_hint(err_msg) or spotify_auth_error_hint(
                '\n'.join(recent)
            ):
                err_msg = SPOTIFY_AUTH_HINT
            elif bitrate == '256k':
                err_msg = SPOTIFY_PREMIUM_HINT
            elif has_network_error:
                err_msg = SPOTIFY_OFFLINE_HINT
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
            elif action == 'spotify_download':
                t = threading.Thread(target=handle_spotify_download, args=(msg,), daemon=True)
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
