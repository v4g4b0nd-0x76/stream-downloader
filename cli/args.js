/**
 * Dependency-free argument parser for the Stream Save CLI/TUI.
 */

/**
 * @param {string[]} argv
 */
export function parseArgs(argv = []) {
  const opts = {
    url: '',
    urls: [],
    help: false,
    list: false,
    json: false,
    download: false,
    telegram: false,
    chapters: false,
    chapter: '',
    yes: false,
    cli: false,
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    quality: '',
    format: '',
    bitrate: '',
    out: '',
    outDir: '',
    cookies: '',
    cookiesFromBrowser: '',
    playerClient: '',
    userAuth: false,
    playlist: null,
    referer: '',
    proxy: '',
    background: null,
    selectTracks: false,
    tracks: '',
    listTracks: false,
    trackLimit: 500,
    concurrency: 6,
    retries: 3,
    queue: '',
    startAt: '',
    endAt: '',
    jobs: 2,
    search: '',
    adult: false,
  };

  const positional = [];
  let noTui = false;
  let sawCli = false;
  let sawTui = false;

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    let flag = raw;
    let inline = null;
    if (raw.startsWith('--')) {
      const eq = raw.indexOf('=');
      if (eq !== -1) {
        flag = raw.slice(0, eq);
        inline = raw.slice(eq + 1);
      }
    }

    const next = () => {
      if (inline != null) return inline;
      i += 1;
      if (i >= argv.length) throw new Error(`${flag} requires a value`);
      return argv[i];
    };

    switch (flag) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--list':
        opts.list = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--download':
        opts.download = true;
        break;
      case '--telegram':
        opts.telegram = true;
        break;
      case '--chapters':
        opts.chapters = true;
        break;
      case '--chapter':
        opts.chapter = next();
        if (!/^\d+$/.test(opts.chapter) || Number(opts.chapter) < 1) {
          throw new Error('--chapter must be a positive chapter number');
        }
        break;
      case '-y':
      case '--yes':
        opts.yes = true;
        break;
      case '--no-tui':
        opts.interactive = false;
        noTui = true;
        break;
      case '--cli':
        opts.cli = true;
        sawCli = true;
        break;
      case '--tui':
        opts.cli = false;
        sawTui = true;
        break;
      case '-q':
      case '--quality':
        opts.quality = next();
        break;
      case '-f':
      case '--format':
        opts.format = next();
        break;
      case '-b':
      case '--bitrate':
        opts.bitrate = next();
        break;
      case '-o':
      case '--out':
        opts.out = next();
        break;
      case '--out-dir':
        opts.outDir = next();
        break;
      case '--cookies':
        opts.cookies = next();
        break;
      case '--cookies-from-browser':
        opts.cookiesFromBrowser = next();
        break;
      case '--player-client':
        opts.playerClient = next();
        break;
      case '--user-auth':
        opts.userAuth = true;
        break;
      case '--playlist':
        opts.playlist = true;
        break;
      case '--no-playlist':
        opts.playlist = false;
        break;
      case '--select-tracks':
        opts.selectTracks = true;
        break;
      case '--tracks':
        opts.tracks = next();
        break;
      case '--list-tracks':
        opts.listTracks = true;
        break;
      case '--track-limit':
        opts.trackLimit = Number(next());
        if (!Number.isFinite(opts.trackLimit) || opts.trackLimit < 1) {
          throw new Error('--track-limit must be a positive number');
        }
        opts.trackLimit = Math.min(2000, Math.round(opts.trackLimit));
        break;
      case '--referer':
        opts.referer = next();
        break;
      case '--background':
        opts.background = true;
        break;
      case '--no-background':
        opts.background = false;
        break;
      case '--proxy':
        opts.proxy = next();
        break;
      case '--concurrency':
        opts.concurrency = Number(next());
        if (!Number.isFinite(opts.concurrency) || opts.concurrency < 1) {
          throw new Error('--concurrency must be a positive number');
        }
        opts.concurrency = Math.min(16, Math.round(opts.concurrency));
        break;
      case '--retries':
        opts.retries = Number(next());
        if (!Number.isFinite(opts.retries) || opts.retries < 0) {
          throw new Error('--retries must be zero or a positive number');
        }
        opts.retries = Math.round(opts.retries);
        break;
      case '--queue':
        opts.queue = next();
        break;
      case '--start-at':
        opts.startAt = next();
        break;
      case '--end-at':
        opts.endAt = next();
        break;
      case '--jobs':
        opts.jobs = Number(next());
        if (!Number.isFinite(opts.jobs) || opts.jobs < 1) {
          throw new Error('--jobs must be a positive number');
        }
        opts.jobs = Math.min(8, Math.round(opts.jobs));
        break;
      case '--search':
        opts.search = next();
        break;
      case '--adult':
        opts.adult = true;
        break;
      default:
        if (flag.startsWith('-')) {
          throw new Error(`Unknown option: ${flag}`);
        }
        positional.push(raw);
    }
  }

  opts.urls = positional.slice();
  opts.url = opts.urls[0] || '';
  if (sawCli && sawTui) {
    throw new Error('Choose either --cli or --tui, not both');
  }
  if (opts.cli && noTui) {
    throw new Error('Choose either --cli or --no-tui, not both');
  }
  if (sawTui && noTui) {
    throw new Error('Choose either --tui or --no-tui, not both');
  }
  const isQueue = Boolean(opts.queue) || opts.urls.length > 1;
  if (isQueue) {
    if (opts.telegram) {
      throw new Error('--telegram cannot be combined with a queue');
    }
    if (opts.chapters || opts.chapter) {
      throw new Error('Chapter options cannot be combined with a queue');
    }
    if (opts.list) {
      throw new Error('--list applies to a single URL, not a queue');
    }
    if (opts.background) {
      throw new Error('--background applies to a single download, not a queue');
    }
    if (opts.selectTracks) {
      throw new Error(
        '--select-tracks needs the interactive single-download flow; use --tracks "<selector>" for queues',
      );
    }
    if (opts.listTracks) {
      throw new Error('--list-tracks applies to a single URL, not a queue');
    }
    if (opts.out) {
      throw new Error(
        '--out applies to a single download; queues use per-item directories (--out-dir is the base)',
      );
    }
  }
  if (opts.telegram && opts.download) {
    throw new Error('Choose either --download or --telegram, not both');
  }
  if (opts.telegram && (opts.chapters || opts.chapter)) {
    throw new Error('Choose either --telegram or chapter downloads, not both');
  }
  if (opts.chapters && opts.chapter) {
    throw new Error('Choose either --chapters or --chapter, not both');
  }
  if (opts.tracks && opts.listTracks) {
    throw new Error('Choose either --tracks or --list-tracks, not both');
  }
  if (opts.tracks && opts.selectTracks) {
    throw new Error('Choose either --tracks or --select-tracks, not both');
  }
  if (opts.listTracks && opts.selectTracks) {
    throw new Error('Choose either --list-tracks or --select-tracks, not both');
  }
  if (
    (opts.chapters || opts.chapter) &&
    (opts.tracks || opts.selectTracks || opts.listTracks)
  ) {
    throw new Error(
      'Chapter downloads cannot be combined with playlist track selection',
    );
  }
  if ((opts.tracks || opts.selectTracks || opts.listTracks) && opts.playlist === false) {
    throw new Error(
      '--tracks/--select-tracks/--list-tracks need playlist mode; drop --no-playlist',
    );
  }
  return opts;
}

export default parseArgs;
