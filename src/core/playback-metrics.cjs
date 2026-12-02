const fs = require('node:fs');
const path = require('node:path');

function normalizedRepresentation(width, height, bitsPerSecond, profile) {
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 16384) || !Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0 || bitsPerSecond > 1000000000) return null;
  profile = typeof profile === 'string' ? profile : '';
  const codec = /(?:hevc|h265)/i.test(profile) ? 'hevc' : /h264/i.test(profile) ? 'h264' : /av1/i.test(profile) ? 'av1' : /vp9/i.test(profile) ? 'vp9' : 'unknown';
  return { width, height, bitsPerSecond, codec };
}

function writeReport(runtimeDir, name, values) {
  if (!runtimeDir) return;
  const file = path.join(runtimeDir, name), temporary = file + '.tmp-' + process.pid;
  try {
    const fd = fs.openSync(temporary, 'w', 0o600);
    try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), ...values }) + '\n'); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
  } catch { try { fs.unlinkSync(temporary); } catch {} }
}

// Persist only playback capability metadata. Never serialize the manifest or its identifiers.
function recordPlaybackRepresentations(runtimeDir, tracks) {
  if (!runtimeDir || !Array.isArray(tracks)) return;
  const representations = [], seen = new Set();
  for (const track of tracks) {
    if (!Array.isArray(track && track.streams)) continue;
    for (const stream of track.streams) {
      if (!stream || representations.length >= 512) break;
      // The audited NRDJS streamInfo adapter multiplies manifest bitrate (kbps) by 1000.
      const representation = normalizedRepresentation(stream.res_w, stream.res_h, typeof stream.bitrate === 'number' ? stream.bitrate * 1000 : NaN, stream.content_profile);
      if (!representation) continue;
      const key = JSON.stringify(representation);
      if (!seen.has(key)) { seen.add(key); representations.push(representation); }
    }
  }
  representations.sort((a, b) => a.height - b.height || a.width - b.width || a.bitsPerSecond - b.bitsPerSecond);
  writeReport(runtimeDir, 'playback-offer.json', { representations });
}

function recordPlaybackSelection(runtimeDir, streamInfo) {
  if (!streamInfo || typeof streamInfo !== 'object') return;
  const selection = normalizedRepresentation(streamInfo.frameWidth, streamInfo.frameHeight, streamInfo.bitsPerSecond, streamInfo.profile);
  if (selection) writeReport(runtimeDir, 'playback-selection.json', { selection });
}

module.exports = { recordPlaybackRepresentations, recordPlaybackSelection };
