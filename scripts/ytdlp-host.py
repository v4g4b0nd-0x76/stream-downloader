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

def resolve_ffmpeg():
    override = os.environ.get("FFMPEG_BIN", "").strip()
    if override and os.path.isfile(override) and os.access(override, os.X_OK):
        return override
    return find_executable('ffmpeg')

def resolve_ytdlp():
    override = os.environ.get("YTDLP_BIN", "").strip()
    if override and os.path.isfile(override) and os.access(override, os.X_OK):
        return override
    spotdl_bin = resolve_spotdl()
    if spotdl_bin:
        sibling = os.path.join(
            os.path.dirname(os.path.realpath(spotdl_bin)), 'yt-dlp'
        )
        if os.path.isfile(sibling) and os.access(sibling, os.X_OK):
            return sibling
    return find_executable('yt-dlp') or find_executable('youtube-dl')

def resolve_spotdl():
    override = os.environ.get("SPOTDL_BIN", "").strip()
    if override and os.path.isfile(override) and os.access(override, os.X_OK):
        return override
    return find_executable('spotdl')

def resolve_js_runtime():
    for name in ('deno', 'bun', 'node'):
        path = find_executable(name)
        if path:
            return name, path
    return None


def youtube_client_options(payload):
    """Extra yt-dlp flags that make extraction look more like a browser."""
    options = []
    cookies_from_browser = (payload.get('cookiesFromBrowser') or '').strip()
    player_client = (payload.get('playerClient') or '').strip()
    if cookies_from_browser:
        options.extend(['--cookies-from-browser', cookies_from_browser])
    if player_client:
        options.extend(['--extractor-args', f'youtube:player_client={player_client}'])
    return options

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
    ffmpeg_bin = resolve_ffmpeg()
    js_runtime = resolve_js_runtime()
    if ytdlp_bin and cached_version is None:
        try:
            res = subprocess.run([ytdlp_bin, '--version', '--no-config'], capture_output=True, text=True, timeout=2)
            cached_version = res.stdout.strip()
        except Exception as e:
            log_debug(f"version check error: {e}")
            cached_version = "ready"
    spotdl_version = get_spotdl_version(spotdl_bin) if spotdl_bin else ''
    warnings = ytdlp_config_warnings()
    if ytdlp_bin and not js_runtime:
        warnings.append(
            'No supported JavaScript runtime (deno/bun/node) found; yt-dlp may '
            'fail YouTube format extraction. Install Deno (recommended) or '
            'Node, then reconnect.'
        )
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
        'jsRuntime': js_runtime[0] if js_runtime else '',
        'jsRuntimePath': js_runtime[1] if js_runtime else '',
        'ytdlpWarnings': warnings,
    }

def format_section_clock(value):
    try:
        total = max(0, int(float(value)))
    except (TypeError, ValueError):
        total = 0
    hours, rem = divmod(total, 3600)
    minutes, seconds = divmod(rem, 60)
    return f'{hours:02d}:{minutes:02d}:{seconds:02d}'


def sanitize_filename(value):
    safe = re.sub(r'[\\/:*?"<>|]+', '_', str(value or ''))
    safe = re.sub(r'\s+', ' ', safe).strip()[:140].strip()
    return safe.replace('%', '%%')


SIZE_UNITS = {
    'B': 1,
    'KB': 1000,
    'MB': 1000 ** 2,
    'GB': 1000 ** 3,
    'TB': 1000 ** 4,
    'KIB': 1024,
    'MIB': 1024 ** 2,
    'GIB': 1024 ** 3,
    'TIB': 1024 ** 4,
}


def parse_size_bytes(value):
    match = re.match(r'^~?\s*([\d.]+)\s*([A-Za-z]+)$', str(value or '').strip())
    if not match:
        return 0
    try:
        amount = float(match.group(1))
    except ValueError:
        return 0
    return int(amount * SIZE_UNITS.get(match.group(2).upper(), 0))


def parse_speed_bps(value):
    text = str(value or '').strip()
    if text.endswith('/s'):
        text = text[:-2]
    return parse_size_bytes(text)


def parse_eta_seconds(value):
    parts = str(value or '').strip().split(':')
    if not parts or not all(part.isdigit() for part in parts):
        return 0
    seconds = 0
    for part in parts:
        seconds = seconds * 60 + int(part)
    return seconds


def youtube_extractor_hint(text):
    lowered = (text or '').lower()
    if 'innertube_context' in lowered or 'extractor error has occurred' in lowered:
        return (
            ' YouTube extractor error: update yt-dlp with "yt-dlp -U" '
            '("pipx runpip spotdl install -U yt-dlp" for the spotDL copy). '
            'If it persists, install a JavaScript runtime (deno, bun, or node) '
            'and reconnect the native host.'
        )
    if 'only images are available' in lowered or 'requested format is not available' in lowered:
        return (
            ' yt-dlp could not resolve YouTube formats. Ensure deno, bun, or node '
            'is on PATH and update yt-dlp; the native host now passes '
            '--js-runtimes automatically. Retry with Best/auto if formats are '
            'still limited.'
        )
    if 'video unavailable' in lowered or 'blocked it' in lowered or 'claimed content' in lowered:
        return (
            ' This video is blocked in your region by the rights holder. '
            'Use a proxy/VPN in another region, choose another video, or try the '
            'Telegram handoff so a different network can attempt it.'
        )
    if 'sign in to confirm' in lowered or 'not a bot' in lowered:
        return (
            ' YouTube requested browser verification. Refresh the cookies file '
            'referenced by your yt-dlp config, then retry.'
        )
    return ''


VIDEO_FORMATS = {'mp4', 'webm', 'mkv', 'mov', 'flv', '3gp', 'm4v'}
AUDIO_FORMATS = {'mp3', 'm4a', 'opus', 'flac', 'ogg', 'wav', 'aac'}


def normalize_formats(info):
    """Reduce yt-dlp's format list to the fields the engine needs."""
    formats = []
    for raw in info.get('formats') or []:
        if not isinstance(raw, dict):
            continue
        try:
            formats.append({
                'format_id': str(raw.get('format_id') or ''),
                'ext': str(raw.get('ext') or ''),
                'vcodec': str(raw.get('vcodec') or ''),
                'acodec': str(raw.get('acodec') or ''),
                'height': int(float(raw.get('height') or 0)),
                'width': int(float(raw.get('width') or 0)),
                'fps': float(raw.get('fps') or 0),
                'abr': float(raw.get('abr') or 0),
                'tbr': float(raw.get('tbr') or 0),
                'filesize': int(float(raw.get('filesize') or 0)),
                'filesize_approx': int(float(raw.get('filesize_approx') or 0)),
                'format_note': str(raw.get('format_note') or ''),
            })
        except (TypeError, ValueError):
            continue
    return formats


def metadata_common(payload):
    """Flags shared by metadata/search extraction."""
    cmd = []
    js_runtime = resolve_js_runtime()
    if js_runtime:
        cmd.extend(['--js-runtimes', js_runtime[0]])
    proxy = (payload.get('proxy') or '').strip()
    if proxy:
        cmd.extend(['--proxy', proxy])
    cmd.extend(youtube_client_options(payload))
    return cmd


def handle_metadata(payload):
    job_id = payload.get('jobId', '')
    url = (payload.get('url') or '').strip()
    proxy = (payload.get('proxy') or '').strip()
    ytdlp_bin = resolve_ytdlp()
    if not ytdlp_bin:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': 'yt-dlp is not available to the native host.',
        })
        return
    if not url:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': 'No URL was provided for metadata extraction.',
        })
        return

    cmd = [
        ytdlp_bin,
        '--dump-single-json',
        '--skip-download',
        '--no-playlist',
        '--no-warnings',
        '--ignore-no-formats-error',
    ]
    js_runtime = resolve_js_runtime()
    if js_runtime:
        cmd.extend(['--js-runtimes', js_runtime[0]])
    if proxy:
        cmd.extend(['--proxy', proxy])
    cmd.extend(youtube_client_options(payload))
    cmd.append(url)

    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    except Exception as exc:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': f'Could not extract video metadata: {exc}',
        })
        return

    if result.returncode != 0:
        lines = [line.strip() for line in (result.stderr or result.stdout or '').splitlines() if line.strip()]
        error_text = lines[-1] if lines else 'yt-dlp metadata extraction failed'
        hint = youtube_extractor_hint(error_text)
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': error_text + hint,
        })
        return

    try:
        info = json.loads(result.stdout)
    except Exception as exc:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': f'Could not parse yt-dlp metadata: {exc}',
        })
        return

    chapters = []
    for chapter in info.get('chapters') or []:
        try:
            start = int(float(chapter.get('start_time')))
            end = int(float(chapter.get('end_time')))
        except (TypeError, ValueError):
            continue
        title = str(chapter.get('title') or '').strip()
        if not title:
            continue
        chapters.append({'start': start, 'end': max(0, end), 'title': title})

    raw_formats = info.get('formats') or []
    send_message({
        'type': 'metadata',
        'jobId': job_id,
        'ok': True,
        'title': str(info.get('title') or ''),
        'duration': float(info.get('duration') or 0),
        'description': str(info.get('description') or ''),
        'chapters': chapters,
        'formatCount': len(raw_formats),
        'formats': normalize_formats(info),
        'thumbnail': str(info.get('thumbnail') or ''),
        'uploader': str(info.get('uploader') or info.get('channel') or ''),
        'extractor': str(info.get('extractor_key') or info.get('extractor') or ''),
        'webpageUrl': str(info.get('webpage_url') or ''),
        'isLive': bool(info.get('is_live')),
    })


def search_entry_url(entry, source_id):
    url = entry.get('url') or entry.get('webpage_url') or ''
    if isinstance(url, str) and url.startswith('http'):
        return url
    page = entry.get('webpage_url')
    if isinstance(page, str) and page.startswith('http'):
        return page
    video_id = entry.get('id')
    ie_key = str(entry.get('ie_key') or entry.get('extractor_key') or source_id or '').lower()
    if video_id and 'youtube' in ie_key:
        return f'https://www.youtube.com/watch?v={video_id}'
    return ''


def handle_search(payload):
    job_id = payload.get('jobId', '')
    query = (payload.get('query') or '').strip()
    targets = payload.get('targets') or []
    try:
        limit = max(1, min(25, int(payload.get('limit') or 10)))
    except (TypeError, ValueError):
        limit = 10

    if not query or not targets:
        send_message({
            'type': 'search',
            'jobId': job_id,
            'ok': True,
            'query': query,
            'results': [],
            'warnings': ['A query and at least one provider are required.'],
        })
        return

    ytdlp_bin = resolve_ytdlp()
    if not ytdlp_bin:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': 'yt-dlp is not available to the native host.',
        })
        return

    results = []
    warnings = []
    for target in targets[:8]:
        if not isinstance(target, dict):
            continue
        target_url = str(target.get('url') or '').strip()
        if not target_url:
            continue
        source_id = str(target.get('id') or '')
        source_label = str(target.get('label') or source_id or 'Web')
        cmd = [
            ytdlp_bin,
            '--dump-single-json',
            '--flat-playlist',
            '--no-warnings',
            '--ignore-errors',
            '--playlist-end', str(limit),
        ]
        cmd.extend(metadata_common(payload))
        cmd.append(target_url)
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
        except Exception as exc:
            warnings.append(f'{source_label}: {exc}')
            continue
        if proc.returncode != 0:
            lines = [line.strip() for line in (proc.stderr or '').splitlines() if line.strip()]
            warnings.append(f'{source_label}: {lines[-1] if lines else "search failed"}')
            continue
        try:
            info = json.loads(proc.stdout)
        except Exception as exc:
            warnings.append(f'{source_label}: bad JSON ({exc})')
            continue
        entries = info.get('entries') if isinstance(info, dict) else None
        if entries is None:
            entries = [info]
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            url = search_entry_url(entry, source_id)
            if not url:
                continue
            thumbnails = entry.get('thumbnails') or []
            thumbnail = entry.get('thumbnail') or ''
            if not thumbnail and thumbnails:
                thumbnail = thumbnails[-1].get('url') or ''
            results.append({
                'id': str(entry.get('id') or ''),
                'url': url,
                'title': str(entry.get('title') or ''),
                'duration': float(entry.get('duration') or 0),
                'thumbnail': str(thumbnail or ''),
                'uploader': str(entry.get('uploader') or entry.get('channel') or ''),
                'extractor': str(entry.get('extractor_key') or entry.get('extractor') or ''),
                'source': source_id,
                'sourceLabel': source_label,
            })
            if len(results) >= 40:
                break
        if len(results) >= 40:
            break

    send_message({
        'type': 'search',
        'jobId': job_id,
        'ok': True,
        'query': query,
        'results': results,
        'warnings': warnings,
    })


def iter_process_lines(proc):
    """Yield stdout lines split on both newlines and carriage returns.

    yt-dlp prints normal lines with \\n, while ffmpeg (used for sectioned
    downloads) rewrites a single progress line with \\r. Iterating the text
    stream would buffer the whole ffmpeg progress block until exit, so read
    raw chunks and split on either terminator.
    """
    fd = proc.stdout.fileno()
    buffer = b''
    while True:
        chunk = os.read(fd, 65536)
        if not chunk:
            break
        buffer += chunk
        while True:
            positions = [idx for idx in (buffer.find(b'\n'), buffer.find(b'\r')) if idx != -1]
            if not positions:
                break
            cut = min(positions)
            line = buffer[:cut]
            buffer = buffer[cut + 1:]
            text = line.decode('utf-8', 'replace').strip()
            if text:
                yield text
    if buffer:
        text = buffer.decode('utf-8', 'replace').strip()
        if text:
            yield text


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
    media_title = (payload.get('title') or '').strip()
    chapter_title = (payload.get('chapterTitle') or '').strip()
    try:
        section_start = (
            int(float(payload.get('sectionStart')))
            if payload.get('sectionStart') is not None
            else None
        )
    except (TypeError, ValueError):
        section_start = None
    try:
        section_end = (
            int(float(payload.get('sectionEnd')))
            if payload.get('sectionEnd') is not None
            else None
        )
    except (TypeError, ValueError):
        section_end = None
    try:
        chapter_number = int(payload.get('chapterIndex', 0)) + 1
    except (TypeError, ValueError):
        chapter_number = 1
    is_section = section_start is not None

    if is_section:
        # Chapter files are named after the chapter only — no video title and
        # no timestamp, so they read like normal track names. A trailing
        # release year is dropped ("Artist - Song (2005)" -> "Artist - Song").
        chapter_label = chapter_title or f'Chapter {chapter_number}'
        cleaned_label = re.sub(r'\s*\((?:19|20)\d{2}\)\s*$', '', chapter_label).strip()
        if cleaned_label:
            chapter_label = cleaned_label
        safe_name = sanitize_filename(chapter_label) or f'chapter-{chapter_number}'
        output_template = f'{safe_name}.%(ext)s'
    else:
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
        playlist_items = (payload.get('playlistItems') or '').strip()
        if playlist_items:
            cmd.extend(['--playlist-items', playlist_items])

    if proxy:
        cmd.extend(['--proxy', proxy])

    ffmpeg_bin = resolve_ffmpeg()
    if ffmpeg_bin:
        cmd.extend(['--ffmpeg-location', os.path.dirname(ffmpeg_bin)])

    js_runtime = resolve_js_runtime()
    if js_runtime:
        cmd.extend(['--js-runtimes', js_runtime[0]])
    cmd.extend(youtube_client_options(payload))

    if is_section:
        end_clock = format_section_clock(section_end) if section_end else ''
        cmd.extend([
            '--download-sections',
            f'*{format_section_clock(section_start)}-{end_clock}',
        ])
        if ffmpeg_bin:
            cmd.append('--force-keyframes-at-cuts')

    format_id = (payload.get('formatId') or '').strip()
    is_audio = (
        target_format in AUDIO_FORMATS
        or quality == 'best_audio'
        or 'audio' in quality.lower()
    )

    if is_audio:
        audio_fmt = target_format if target_format in AUDIO_FORMATS else 'mp3'
        if format_id:
            cmd.extend(['-f', format_id])
        cmd.extend(['-x', '--audio-format', audio_fmt, '--audio-quality', '0'])
    elif format_id:
        merge_format = target_format if target_format in VIDEO_FORMATS else 'mp4'
        cmd.extend(['-f', format_id, '--merge-output-format', merge_format])
    else:
        # Prefer MP4/AAC when available, then fall back to any video/audio pair.
        # At 480p and below prefer a single progressive file: one connection
        # avoids the per-stream throttling that DASH fragments can hit.
        height_match = re.search(r'(\d{3,4})p', quality)
        if height_match:
            max_h = int(height_match.group(1))
            if max_h <= 480:
                fmt = (
                    f"b[height<={max_h}][ext=mp4]"
                    f"/bv*[height<={max_h}][ext=mp4]+ba*[ext=m4a]"
                    f"/bv*[height<={max_h}]+ba/b[height<={max_h}]"
                    "/best"
                )
            else:
                fmt = (
                    f"bv*[height<={max_h}][ext=mp4]+ba*[ext=m4a]"
                    f"/b[height<={max_h}][ext=mp4]"
                    f"/bv*[height<={max_h}]+ba/b[height<={max_h}]"
                    "/best"
                )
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
            bufsize=0,
            env=proc_env,
            preexec_fn=os.setsid if hasattr(os, 'setsid') else None,
        )
        if job_id:
            with active_lock:
                active_processes[job_id] = proc

        send_message({
            'type': 'progress',
            'jobId': job_id,
            'phase': 'starting',
            'message': 'resolving stream…',
        })

        dest_filename = ""
        output_lines = []
        final_files = []
        item_candidates = []
        item_index = 0
        item_count = 0
        item_title = ''

        progress_re = re.compile(
            r'\[download\]\s+(\d+\.?\d*)%\s+of\s+~?\s*(\S+)'
            r'(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?'
            r'(?:\s+\(frag\s+(\d+)/(\d+)\))?'
        )
        retry_re = re.compile(
            r'\[download\].*(?:retrying|got error|unable to download fragment|'
            r'giving up after|connection.*reset|timed out)',
            re.IGNORECASE,
        )
        dest_re = re.compile(r'(?:Destination:\s+|Merging formats into\s+["\']?|Correcting container in\s+["\']?)(.+?)(?:["\']?$|\s*\()')
        already_re = re.compile(r'\[download\]\s+(.+)\s+has already been downloaded')
        item_re = re.compile(r'\[download\]\s+Downloading item\s+(\d+)\s+of\s+(\d+)')
        info_re = re.compile(r'\[info\]\s+(.+?):\s+Downloading \d+ format')
        ffmpeg_progress_re = re.compile(
            r'size=\s*([\d.]+\s*[kKmMgG]?i?[bB])\s+'
            r'time=(\d+):(\d+):(\d+(?:\.\d+)?)\s+'
            r'bitrate=\s*(\S+)\s+speed=\s*([\d.]+)x'
        )
        range_re = re.compile(r'time ranges?:\s*([\d.]+)-([\d.]+)')
        sleep_re = re.compile(r'Sleeping\s+([\d.]+)\s+seconds')

        section_span = (
            float(section_end - section_start)
            if section_end and section_start is not None and section_end > section_start
            else 0.0
        )
        last_ffmpeg_size = 0
        last_ffmpeg_at = 0.0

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

        for line_str in iter_process_lines(proc):
            output_lines.append(line_str)

            m_range = range_re.search(line_str)
            if m_range:
                try:
                    range_start = float(m_range.group(1))
                    range_end = float(m_range.group(2))
                    if range_end > range_start:
                        section_span = range_end - range_start
                except ValueError:
                    pass

            m_sleep = sleep_re.search(line_str)
            if m_sleep:
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'phase': 'waiting',
                    'message': f"YouTube asked to wait {m_sleep.group(1)}s",
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                })
                continue

            m_ffmpeg = ffmpeg_progress_re.search(line_str)
            if m_ffmpeg:
                size = parse_size_bytes(m_ffmpeg.group(1))
                elapsed = (
                    int(m_ffmpeg.group(2)) * 3600
                    + int(m_ffmpeg.group(3)) * 60
                    + float(m_ffmpeg.group(4))
                )
                speed_factor = float(m_ffmpeg.group(6))
                now = time.monotonic()
                delta = now - last_ffmpeg_at if last_ffmpeg_at else 0.0
                speed_bps = 0
                if delta > 0 and size > last_ffmpeg_size:
                    speed_bps = int((size - last_ffmpeg_size) / delta)
                last_ffmpeg_size = size
                last_ffmpeg_at = now

                context = []
                if item_count:
                    context.append(f"Item {item_index}/{item_count}")
                if item_title:
                    context.append(item_title)
                event = {
                    'type': 'progress',
                    'jobId': job_id,
                    'phase': 'downloading',
                    'loaded': size,
                    'speedBps': speed_bps,
                    'message': " · ".join(context),
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                }
                if section_span:
                    pct = min(99.0, max(0.0, (elapsed / section_span) * 100.0))
                    event['percent'] = item_progress_percent(pct)
                    event['itemPercent'] = round(pct, 1)
                    if speed_factor > 0:
                        event['etaSeconds'] = int(
                            max(0.0, section_span - elapsed) / speed_factor
                        )
                send_message(event)
                continue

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
                total = parse_size_bytes(m_prog.group(2) or '')
                speed_bps = parse_speed_bps(m_prog.group(3) or '')
                eta_seconds = parse_eta_seconds(m_prog.group(4) or '')
                frag_index = int(m_prog.group(5)) if m_prog.group(5) else 0
                frag_count = int(m_prog.group(6)) if m_prog.group(6) else 0
                loaded = int(total * (pct / 100.0)) if total else 0
                context = []
                if item_count:
                    context.append(f"Item {item_index}/{item_count}")
                if item_title:
                    context.append(item_title)

                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'percent': item_progress_percent(pct),
                    'itemPercent': round(pct, 1),
                    'loaded': loaded,
                    'total': total,
                    'speedBps': speed_bps,
                    'etaSeconds': eta_seconds,
                    'fragIndex': frag_index or None,
                    'fragCount': frag_count or None,
                    'message': " · ".join(context),
                    'phase': 'downloading',
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                })
            elif retry_re.search(line_str):
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'phase': 'retry',
                    'message': line_str[:140],
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                })
            elif '[ExtractAudio]' in line_str or '[ffmpeg]' in line_str:
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
                    'message': 'Converting audio with ffmpeg…',
                    'phase': 'saving',
                    'itemIndex': item_index or None,
                    'itemCount': item_count or None,
                })
            elif '[Merger]' in line_str:
                send_message({
                    'type': 'progress',
                    'jobId': job_id,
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
            hint = youtube_extractor_hint(err_msg)
            if hint:
                err_msg += hint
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

    ffmpeg_bin = resolve_ffmpeg()
    if ffmpeg_bin:
        cmd.extend(['--ffmpeg', ffmpeg_bin])

    yt_dlp_args = []
    js_runtime = resolve_js_runtime()
    if js_runtime:
        yt_dlp_args.extend(['--js-runtimes', js_runtime[0]])
    yt_dlp_args.extend(youtube_client_options(payload))
    if yt_dlp_args:
        cmd.extend(['--yt-dlp-args', ' '.join(yt_dlp_args)])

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

def handle_list_playlist(payload):
    """List playlist/mix entries for the track selector."""
    job_id = payload.get('jobId', '')
    url = (payload.get('url') or '').strip()
    try:
        limit = max(1, min(2000, int(payload.get('limit') or 500)))
    except (TypeError, ValueError):
        limit = 500

    ytdlp_bin = resolve_ytdlp()
    if not ytdlp_bin:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': 'yt-dlp is not available to the native host.',
        })
        return
    if not url:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': 'No playlist URL was provided.',
        })
        return

    cmd = [
        ytdlp_bin,
        '--dump-single-json',
        '--flat-playlist',
        '--yes-playlist',
        '--no-warnings',
        '--ignore-errors',
        '--playlist-end',
        str(limit),
    ]
    cmd.extend(metadata_common(payload))
    cmd.append(url)

    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    except Exception as exc:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': f'Could not list the playlist: {exc}',
        })
        return

    if result.returncode != 0 and not result.stdout.strip():
        lines = [line.strip() for line in (result.stderr or '').splitlines() if line.strip()]
        error_text = lines[-1] if lines else 'yt-dlp playlist listing failed'
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': error_text,
        })
        return

    try:
        info = json.loads(result.stdout)
    except Exception as exc:
        send_message({
            'type': 'error',
            'jobId': job_id,
            'ok': False,
            'error': f'Could not parse the playlist listing: {exc}',
        })
        return

    raw_entries = info.get('entries') if isinstance(info, dict) else None
    if raw_entries is None:
        raw_entries = []

    entries = []
    for raw in raw_entries:
        if not isinstance(raw, dict):
            continue
        entries.append({
            'index': len(entries) + 1,
            'id': str(raw.get('id') or ''),
            'title': str(raw.get('title') or '') or f'Track {len(entries) + 1}',
            'uploader': str(
                raw.get('uploader')
                or raw.get('channel')
                or raw.get('artist')
                or ''
            ),
            'duration': float(raw.get('duration') or 0),
            'url': search_entry_url(raw, 'youtube'),
        })

    total = info.get('playlist_count') if isinstance(info, dict) else None
    send_message({
        'type': 'playlist',
        'jobId': job_id,
        'ok': True,
        'title': str(info.get('title') or '') if isinstance(info, dict) else '',
        'total': int(total) if total else len(entries),
        'entries': entries,
        'truncated': bool(total and total > len(entries)),
    })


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
            elif action == 'metadata':
                t = threading.Thread(target=handle_metadata, args=(msg,), daemon=True)
                t.start()
            elif action == 'search':
                t = threading.Thread(target=handle_search, args=(msg,), daemon=True)
                t.start()
            elif action == 'list_playlist':
                t = threading.Thread(target=handle_list_playlist, args=(msg,), daemon=True)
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
