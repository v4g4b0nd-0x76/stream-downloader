/** Message type constants shared by popup ↔ background. */

export const MSG = Object.freeze({
  GET_STREAMS: 'getStreams',
  CLEAR_STREAMS: 'clearStreams',
  REFRESH_TAB: 'refreshTab',
  START_WATCHING: 'startWatching',
  STOP_WATCHING: 'stopWatching',
  DOWNLOAD_STREAM: 'downloadStream',
  CANCEL_DOWNLOAD: 'cancelDownload',
  INSPECT_PLAYLIST: 'inspectPlaylist',
  DOWNLOAD_PROGRESS: 'downloadProgress',
});

export default MSG;
