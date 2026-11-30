# Engine architecture

Stream Save now has one shared, isomorphic engine used by the browser extension and
the Node CLI/TUI. A future web server can import the same modules.

## Layers

```
engine/                 Public, platform-neutral API
  source.js             URL → source descriptor (HLS/progressive/YouTube/Spotify)
  hls.js                HLS inspect/download re-exports
  progressive.js        Direct media probing/downloading
  format.js             bytes/bitrate/duration formatting
  native-node.js        Node adapter for the Python native bridge

download/               HLS implementation (parser, segments, AES, muxer, progress)
lib/                    Shared pure helpers (detection, m3u8, Spotify, sizes)
scripts/ytdlp-host.py   Native bridge shared by extension and CLI

background.js           Extension orchestration only (tabs, storage, queue, detection)
popup/                  Extension UI
cli/ + bin/             Terminal UI and command entry point
```

The extension imports HLS work through `engine/hls.js`. The CLI uses
`engine/source.js` for link inspection and `engine/hls.js` /
`engine/progressive.js` for downloads. YouTube, Spotify, and any other
platform link go through the same Python host in both cases; the extension uses
`connectNative`, the CLI uses `engine/native-node.js`. `lib/platforms.js` is the
shared host/category/format registry, and `engine/search.js` fans a query out to
the native host's search action.

## Inspect a link

```js
import { inspectSource, pickQuality, pickFormat } from './engine/index.js';

const source = await inspectSource('https://cdn.example/master.m3u8');

console.log(source.kind);       // 'hls' | 'progressive' | 'youtube' | 'platform' | 'generic' | ...
console.log(source.qualities);  // [{ id, label, bandwidth, sizeBytes }, ...]
console.log(source.formats);    // ['mp4', 'm4a', ...]
```

Direct links use fetch only. YouTube and Spotify classification is static. Known
platform hosts are matched by `lib/platforms.js` and enriched through
`options.native.metadata()` so `source.qualitiesByFormat` reflects the real
yt-dlp formats. Unknown pages fall back to a generic native job when the bridge
is available. The native tools are needed when downloading:

```js
if (source.requiresNative === 'ytdlp') {
  // use engine/native-node.js
}
```

Watch pages work too. When the URL returns HTML, `inspectSource` extracts the
embedded progressive/HLS URLs (signed CDN links deduped by path, unrelated ids
filtered out) and returns a normal `progressive`/`hls` source with
`pageUrl`/`referer` set. Send that `referer` when downloading: the URL's
`secure=…,<epoch>` suffix is an expiry, so re-inspect the page rather than reuse
a copied link. If the page has no embedded media and a native bridge was passed,
it returns a `generic` source instead of throwing.

## Search across platforms

```js
import { searchSources } from './engine/index.js';

const results = await searchSources('lofi mix', {
  native,              // createNodeNativeBridge() or the extension adapter
  limit: 10,
  includeAdult: false, // opt-in category
});
// [{ url, title, platform, platformLabel, duration, thumbnail }, ...]
```

Each result URL can be passed straight back to `inspectSource`. The host runs
yt-dlp with `--dump-single-json --flat-playlist` for each target (YouTube
`ytsearch`, SoundCloud `scsearch`, and registered site search URLs).

## Download direct media

```js
import {
  inspectSource,
  downloadHls,
  pickQuality,
  pickFormat,
} from './engine/index.js';

const source = await inspectSource(masterUrl);
const quality = pickQuality(source, '720p');
const format = pickFormat(source, 'mp4');

const result = await downloadHls({
  masterUrl: source.url,
  selectedVariantUrl: quality.id,
  format,
  concurrency: 6,
  retries: 3,
  onProgress: (p) => console.log(p.phase, p.percent, p.message),
});

// result.blob is a Blob; persist it with the browser save bridge,
// fs.writeFile, object storage, etc.
```

`downloadProgressive()` returns a Blob too. `openProgressive()` exposes the
`Response` when a caller wants to stream the body directly.

## Native bridge

The Python host is the single implementation of yt-dlp/spotDL command construction,
progress parsing, cookies, proxy handling, and error hints.

- **Actions:** `check`, `metadata` (title/chapters/real `formats[]`), `search`
  (`targets` → flat results), `download` (`formatId` for exact platform
  renditions), `spotify_download`, `cancel`.
- **Extension:** `runtime.connectNative('com.stream_save.ytdlp')`
- **CLI/server:** `createNodeNativeBridge()` from `engine/native-node.js`, which
  spawns `scripts/ytdlp-host.py` with the WebExtension length-prefixed framing.

Native bridge interface:

```js
bridge.check()                         // tools/versions
bridge.download(payload, hooks)        // yt-dlp
bridge.downloadSpotify(payload, hooks) // spotDL
```

Payloads support `outputDir`, `format`, `quality`/`bitrate`, `downloadPlaylist`,
`cookieFile`, `userAuth`, and `proxy`.

## Web server notes

- `engine/source.js`, `engine/hls.js`, and `engine/progressive.js` use only
  web-standard APIs. Inject a fetch implementation and request headers (Referer,
  cookies) when needed.
- Persist `result.blob` to object storage or pipe it to a response.
- HLS assembly currently builds a Blob in memory. For very large files, add a
  sink adapter (write ordered segments to disk/object storage) rather than
  buffering the entire asset.
- YouTube/Spotify jobs write files through the native tools. A server should run
  them in a sandbox and provide a per-job output directory.
- DRM/SAMPLE-AES is not supported, and Spotify audio is never fetched from
  Spotify; spotDL matches it from YouTube and embeds Spotify metadata/artwork.

## Tests

```bash
npm test
```

The suite covers URL/detection helpers, HLS parsing/downloading, source
inspection, CLI arguments, the native-host protocol, and the Node native bridge.
