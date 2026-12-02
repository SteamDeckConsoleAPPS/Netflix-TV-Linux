'use strict';

// Compressed streaming capacity offered to the adaptive player, not a claim
// that this amount has already been allocated or that a quality is authorized.
const STREAMING_POOL_BYTES = 64 * 1024 * 1024;
const LEGACY_POOL_BYTES = 8 * 1024 * 1024;

function createMediaBufferBudget() {
  let video = STREAMING_POOL_BYTES - LEGACY_POOL_BYTES, audio = LEGACY_POOL_BYTES;
  return Object.freeze({
    set(videoBytes, audioBytes) {
      const valid = value => Number.isSafeInteger(value) && value > 0 && value <= STREAMING_POOL_BYTES;
      const shared = videoBytes === STREAMING_POOL_BYTES && audioBytes === STREAMING_POOL_BYTES;
      if (!valid(videoBytes) || !valid(audioBytes) || !shared && videoBytes + audioBytes > STREAMING_POOL_BYTES) return { success: false };
      video = videoBytes; audio = audioBytes; return { success: true };
    },
    status() {
      // These are logical capacity limits. Legacy usedSize accounting remains
      // approximate; do not interpret zero as a physical-memory measurement.
      const pool = size => ({ usedSize: 0, limitSize: size, reservable: size, size });
      return { success: true, video: pool(video), audio: pool(audio) };
    },
  });
}

module.exports = Object.freeze({ STREAMING_POOL_BYTES, LEGACY_POOL_BYTES, createMediaBufferBudget });
