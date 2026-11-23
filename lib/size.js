/**
 * Size estimation helpers (no browser APIs).
 */

/**
 * Parse a human-readable duration from Spotify descriptions or media metadata.
 * Examples: "2 hr 38 min", "2h 38m", "158 min", "3:52", "1:02:03".
 * @param {string} text
 * @returns {number} seconds, 0 when unknown
 */
export function parseHumanDuration(text) {
  const value = String(text || '').toLowerCase();
  if (!value) return 0;

  const hours = value.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/);
  const minutes = value.match(/(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)\b/);
  const seconds = value.match(/(\d+)\s*(?:s|sec|secs|second|seconds)\b/);

  let total = 0;
  if (hours) total += Number(hours[1]) * 3600;
  if (minutes) total += Number(minutes[1]) * 60;
  if (seconds) total += Number(seconds[1]);
  if (total > 0) return total;

  const clock = value.match(/\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b/);
  if (clock) {
    if (clock[1] != null) {
      return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    }
    return Number(clock[2]) * 60 + Number(clock[3]);
  }

  return 0;
}

/**
 * @param {number} bandwidthBps bits per second from the HLS variant
 * @param {number} durationSec
 * @returns {number} estimated bytes, 0 when inputs are unusable
 */
export function estimateHlsBytes(bandwidthBps, durationSec) {
  const bandwidth = Number(bandwidthBps);
  const duration = Number(durationSec);
  if (!Number.isFinite(bandwidth) || bandwidth <= 0) return 0;
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return (bandwidth / 8) * duration;
}

/**
 * @param {string} bitrate
 * @returns {number} kbps used for estimates
 */
export function spotifyBitrateKbps(bitrate) {
  return bitrate === '256k' ? 256 : 128;
}

/**
 * @param {number} durationSec
 * @param {string} bitrate
 * @returns {number} estimated bytes, 0 when the duration is unknown
 */
export function estimateSpotifyBytes(durationSec, bitrate) {
  const duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return (spotifyBitrateKbps(bitrate) * 1000 * duration) / 8;
}

export default {
  parseHumanDuration,
  estimateHlsBytes,
  spotifyBitrateKbps,
  estimateSpotifyBytes,
};
