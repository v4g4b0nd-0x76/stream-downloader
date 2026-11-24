/**
 * Dependency-free argument parser for the Stream Save CLI/TUI.
 */

/**
 * @param {string[]} argv
 */
export function parseArgs(argv = []) {
  const opts = {
    url: '',
    help: false,
    list: false,
    json: false,
    download: false,
    telegram: false,
    chapters: false,
    chapter: '',
    yes: false,
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    quality: '',
    format: '',
    bitrate: '',
    out: '',
    outDir: '',
    cookies: '',
    userAuth: false,
    playlist: null,
    referer: '',
    proxy: '',
    concurrency: 6,
    retries: 3,
  };

  const positional = [];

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
      case '--user-auth':
        opts.userAuth = true;
        break;
      case '--playlist':
        opts.playlist = true;
        break;
      case '--no-playlist':
        opts.playlist = false;
        break;
      case '--referer':
        opts.referer = next();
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
      default:
        if (flag.startsWith('-')) {
          throw new Error(`Unknown option: ${flag}`);
        }
        positional.push(raw);
    }
  }

  opts.url = positional[0] || '';
  if (positional.length > 1) {
    throw new Error('Only one URL can be downloaded at a time');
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
  return opts;
}

export default parseArgs;
