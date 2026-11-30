/** Message type constants shared by popup ↔ background. */

export const MSG = Object.freeze({
  GET_STREAMS: 'getStreams',
  CLEAR_STREAMS: 'clearStreams',
  REFRESH_TAB: 'refreshTab',
  START_WATCHING: 'startWatching',
  STOP_WATCHING: 'stopWatching',
  DOWNLOAD_STREAM: 'downloadStream',
  ENQUEUE_DOWNLOAD: 'enqueueDownload',
  CANCEL_DOWNLOAD: 'cancelDownload',
  GET_QUEUE: 'getQueue',
  CLEAR_COMPLETED_QUEUE: 'clearCompletedQueue',
  GET_HISTORY: 'getHistory',
  CLEAR_HISTORY: 'clearHistory',
  INSPECT_PLAYLIST: 'inspectPlaylist',
  DOWNLOAD_PROGRESS: 'downloadProgress',
  QUEUE_UPDATED: 'queueUpdated',
  GET_SETTINGS: 'getSettings',
  SAVE_SETTINGS: 'saveSettings',
  SCAN_DOM: 'scanDom',
  DOM_MEDIA_FOUND: 'domMediaFound',
  YOUTUBE_PLAYLIST_DETECTED: 'youtubePlaylistDetected',
  YOUTUBE_CHAPTERS_DETECTED: 'youtubeChaptersDetected',
  SPOTIFY_MEDIA_DETECTED: 'spotifyMediaDetected',
  TEST_PROXY: 'testProxy',
  STREAMS_UPDATED: 'streamsUpdated',
  CHECK_YTDLP: 'checkYtDlp',
  INSPECT_SOURCE: 'inspectSource',
  SEARCH_SOURCES: 'searchSources',
});

export default MSG;
