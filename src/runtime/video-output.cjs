'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_DIMENSION = 8191;
const MAX_PAYLOAD_BYTES = 128 * 1024 * 1024;
function frameLayout(width, height, format) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) throw new RangeError('Invalid video dimensions.');
  if (format !== 'i420' && format !== 'rgba') throw new TypeError('Unsupported video frame format.');
  const yBytes = width * height, chromaBytes = Math.ceil(width / 2) * Math.ceil(height / 2);
  const bytes = format === 'i420' ? yBytes + chromaBytes * 2 : yBytes * 4;
  if (!Number.isSafeInteger(bytes) || bytes > MAX_PAYLOAD_BYTES) throw new RangeError('Video frame exceeds the output limit.');
  return { width, height, bytes, yBytes, chromaBytes };
}

// CDM responses contain a big-endian size followed by packed, eight-bit Y/U/V planes.
// Copy each frame so a queued frame never aliases a mutable response or another frame.
function cdmI420Frames(data, maximumFrames = 4) {
  if (!Buffer.isBuffer(data) || !Number.isInteger(maximumFrames) || maximumFrames < 1 || maximumFrames > 12 || data.length > MAX_PAYLOAD_BYTES) throw new TypeError('Invalid CDM frame response.');
  const entries = [];
  for (let at = 0; at < data.length;) {
    if (at + 8 > data.length || entries.length >= maximumFrames) throw new RangeError('Invalid CDM frame response length.');
    const width = data.readUInt32BE(at), height = data.readUInt32BE(at + 4), layout = frameLayout(width, height, 'i420');
    at += 8;
    if (layout.bytes > data.length - at) throw new RangeError('Truncated CDM video frame.');
    entries.push({ width, height, start: at, end: at + layout.bytes }); at += layout.bytes;
  }
  return entries.map(entry => ({ w: entry.width, h: entry.height, frame: Buffer.from(data.subarray(entry.start, entry.end)), format: 'i420' }));
}

function frameHeader(size, payload, sequence, format = 'rgba') {
  const layout = frameLayout(size.w, size.h, format);
  if (!Buffer.isBuffer(payload) || payload.length !== layout.bytes || !Number.isInteger(sequence) || sequence < 1 || sequence > 0xffffffff) throw new RangeError('Invalid video frame packet.');
  const header = Buffer.alloc(format === 'i420' ? 24 : 12);
  if (format === 'i420') {
    header.write('NTV1', 0, 'ascii'); header.writeUInt32LE(size.w, 4); header.writeUInt32LE(size.h, 8); header.writeUInt32LE(sequence, 12);
    header.writeUInt32LE(1, 16); header.writeUInt32LE(1, 20); // I420 8-bit; explicit BT.601 limited, matching the legacy conversion.
  } else {
    header.writeUInt32LE(size.w, 0); header.writeUInt32LE(size.h, 4); header.writeUInt32LE(sequence, 8);
  }
  return header;
}
function writeVideoFrame(file, size, payload, sequence, format) {
  const header = frameHeader(size, payload, sequence, format);
  const directory = path.dirname(file), stat = fs.lstatSync(directory);
  if (!path.isAbsolute(file) || stat.isSymbolicLink() || !stat.isDirectory() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new Error('Video output requires a private owned directory.');
  const temporary = path.join(directory, '.video-' + process.pid + '-' + crypto.randomBytes(8).toString('hex'));
  let fd;
  try {
    fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    const write = data => { for (let at = 0; at < data.length;) { const written = fs.writeSync(fd, data, at, data.length - at); if (written <= 0) throw new Error('Incomplete video frame write.'); at += written; } };
    write(header); write(payload); fs.closeSync(fd); fd = undefined; fs.renameSync(temporary, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch {}
  }
}

function boxes(data, start, end) {
  const result = [];
  for (let at = start; at < end;) {
    if (at + 8 > end || result.length >= 4096) return [];
    const size = data.readUInt32BE(at);
    if (size < 8 || size > end - at) return [];
    result.push({ type: data.toString('ascii', at + 4, at + 8), start: at + 8, end: at + size }); at += size;
  }
  return result;
}
function compressedVideoCodec(data) {
  if (!Buffer.isBuffer(data) || data.length > 16 * 1024 * 1024) return null;
  const child = (entry, type) => boxes(data, entry.start, entry.end).find(item => item.type === type);
  const moov = boxes(data, 0, data.length).find(entry => entry.type === 'moov'); if (!moov) return null;
  for (const track of boxes(data, moov.start, moov.end).filter(entry => entry.type === 'trak')) {
    const mdia = child(track, 'mdia'); if (!mdia) continue;
    const handler = child(mdia, 'hdlr'); if (!handler || handler.end - handler.start < 12 || data.toString('ascii', handler.start + 8, handler.start + 12) !== 'vide') continue;
    const minf = child(mdia, 'minf'), stbl = minf && child(minf, 'stbl'), stsd = stbl && child(stbl, 'stsd');
    if (!stsd || stsd.end - stsd.start < 8) continue;
    const entries = boxes(data, stsd.start + 8, stsd.end);
    if (entries.length !== data.readUInt32BE(stsd.start + 4)) continue;
    for (const entry of entries) {
      const codec = ['avc1', 'avc3'].includes(entry.type) ? 'h264' : ['hvc1', 'hev1'].includes(entry.type) ? 'hevc' : null;
      if (!codec || entry.end - entry.start < 78) continue;
      if (boxes(data, entry.start + 78, entry.end).some(item => item.type === (codec === 'h264' ? 'avcC' : 'hvcC') && item.end > item.start)) return codec;
    }
  }
  return null;
}

function mp4VideoMetadata(data) {
  const result = { sampleDescriptionCount: 0, entries: [] };
  if (!Buffer.isBuffer(data) || data.length > 16 * 1024 * 1024) return result;
  const child = (entry, type) => boxes(data, entry.start, entry.end).find(item => item.type === type);
  const moov = boxes(data, 0, data.length).find(entry => entry.type === 'moov'); if (!moov) return result;
  for (const track of boxes(data, moov.start, moov.end).filter(entry => entry.type === 'trak')) {
    const mdia = child(track, 'mdia'), handler = mdia && child(mdia, 'hdlr');
    if (!handler || handler.end - handler.start < 12 || data.toString('ascii', handler.start + 8, handler.start + 12) !== 'vide') continue;
    const minf = child(mdia, 'minf'), stbl = minf && child(minf, 'stbl'), stsd = stbl && child(stbl, 'stsd');
    if (!stsd || stsd.end - stsd.start < 8) continue;
    const entries = boxes(data, stsd.start + 8, stsd.end), count = data.readUInt32BE(stsd.start + 4);
    if (count !== entries.length || count > 32) continue;
    result.sampleDescriptionCount = count;
    for (const entry of entries) {
      if (entry.end - entry.start < 78) continue;
      const type = ['avc1', 'avc3', 'hvc1', 'hev1', 'encv'].includes(entry.type) ? entry.type : 'unknown';
      const children = boxes(data, entry.start + 78, entry.end), avcc = children.find(item => item.type === 'avcC'), hvcc = children.find(item => item.type === 'hvcC');
      const value = { fourCC: type, width: data.readUInt16BE(entry.start + 24), height: data.readUInt16BE(entry.start + 26), config: hvcc ? 'hvcC' : avcc ? 'avcC' : 'missing' };
      if (hvcc && hvcc.end - hvcc.start >= 23) { value.bitDepth = 8 + (data[hvcc.start + 17] & 7); value.nalLengthBytes = 1 + (data[hvcc.start + 21] & 3); value.profile = data[hvcc.start + 1] & 31; }
      else if (avcc && avcc.end - avcc.start >= 5) { value.nalLengthBytes = 1 + (data[avcc.start + 4] & 3); value.profile = data[avcc.start + 1]; }
      result.entries.push(value);
    }
    break;
  }
  return result;
}
function fragmentSampleDescriptions(data) {
  const result = new Set();
  if (!Buffer.isBuffer(data) || data.length > MAX_PAYLOAD_BYTES) return [];
  for (const moof of boxes(data, 0, data.length).filter(entry => entry.type === 'moof')) for (const traf of boxes(data, moof.start, moof.end).filter(entry => entry.type === 'traf')) {
    for (const tfhd of boxes(data, traf.start, traf.end).filter(entry => entry.type === 'tfhd')) {
      if (tfhd.end - tfhd.start < 8) continue;
      const flags = data.readUInt32BE(tfhd.start) & 0xffffff, at = tfhd.start + 8 + ((flags & 1) ? 8 : 0);
      if ((flags & 2) && at + 4 <= tfhd.end) { const index = data.readUInt32BE(at); if (index <= 65535) result.add(index); }
    }
  }
  return [...result].slice(0, 32).sort((a, b) => a - b);
}
function mp4MediaFacts(data) {
  const result = { sampleCount: 0, mediaBytes: 0 };
  if (!Buffer.isBuffer(data) || data.length > MAX_PAYLOAD_BYTES) return result;
  const top = boxes(data, 0, data.length);
  for (const entry of top) {
    if (entry.type === 'mdat') result.mediaBytes += entry.end - entry.start;
    if (entry.type !== 'moof') continue;
    for (const traf of boxes(data, entry.start, entry.end).filter(item => item.type === 'traf')) for (const trun of boxes(data, traf.start, traf.end).filter(item => item.type === 'trun')) {
      if (trun.end - trun.start < 8) continue;
      const count = data.readUInt32BE(trun.start + 4);
      if (count <= 1000000) result.sampleCount += count;
    }
  }
  return result;
}

const FFMPEG_ERROR_PATTERNS = Object.freeze([
  ['CUDA_UNAVAILABLE', /cannot load libcuda|could not dynamically load cuda|cuda_error_no_device|no cuda capable device|device creation failed|no device available for decoder/i],
  ['NVDEC_UNAVAILABLE', /cannot load libnvcuvid|cannot load cuvid|unknown decoder.*cuvid|no capable devices found|cuvidgetdecodercaps.*failed/i],
  ['NVDEC_UNSUPPORTED', /cuvid.*not supported|unsupported.*(?:chroma|bit depth|codec)|codec.*not supported/i],
  ['INVALID_NAL', /invalid nal|error parsing nal|no start code|nal unit.*(?:invalid|error)|pps id out of range|sps.*(?:invalid|error)|could not find ref with poc/i],
  ['CODEC_PARAMETERS', /could not find codec parameters|invalid extradata|error parsing.*(?:avc|hevc|hvcc)|unspecified size|no frame!/i],
  ['MP4_STRUCTURE', /invalid data found when processing input|moov atom not found|could not find corresponding track|trun track id unknown|error reading header|invalid stsd|invalid sample/i],
  ['PIXEL_CONVERSION', /impossible to convert|failed to configure output pad|error reinitializing filters|error while filtering|invalid output format/i],
  ['DECODER_INITIALIZATION', /error while opening decoder|error initializing decoder|failed setup for format|hardware device setup failed/i],
]);
function classifyFfmpegErrors(text) {
  const bounded = typeof text === 'string' ? text.slice(-8192) : '';
  return FFMPEG_ERROR_PATTERNS.filter(([, pattern]) => pattern.test(bounded)).map(([code]) => code);
}
function decodeFailureReporter(runtimeDir, index) {
  const file = runtimeDir && Number.isInteger(index) && index >= 0 ? path.join(runtimeDir, 'media-decode-failure-' + index + '.json') : null;
  return ({ init, fragments = [], originalSampleDescriptions = [], stderr = '', nvdec = false, fallback = false, exitCode, signal, completeFrames, inputBytes, inputComplete, inputSampleCount, inputMediaBytes }) => {
    if (!file) return;
    const smallInteger = (value, limit) => Number.isSafeInteger(value) && value >= 0 && value <= limit ? value : null;
    const descriptions = new Set(); for (const fragment of fragments.slice(0, 64)) for (const value of fragmentSampleDescriptions(fragment)) descriptions.add(value);
    const result = { schemaVersion: 1, updatedAt: new Date().toISOString(), decoder: nvdec ? 'nvdec' : 'software', fallback: fallback === true,
      exitCode: Number.isInteger(exitCode) && exitCode >= -255 && exitCode <= 255 ? exitCode : null,
      signal: ['SIGKILL', 'SIGTERM', 'SIGSEGV', 'SIGABRT'].includes(signal) ? signal : null,
      completeFrames: smallInteger(completeFrames, 10000000), inputBytes: smallInteger(inputBytes, 1024 * 1024 * 1024), inputComplete: inputComplete === true,
      inputSampleCount: smallInteger(inputSampleCount, 10000000), inputMediaBytes: smallInteger(inputMediaBytes, 1024 * 1024 * 1024),
      errorClasses: classifyFfmpegErrors(stderr), initialization: mp4VideoMetadata(init), sampleDescriptionIndices: [...descriptions].sort((a, b) => a - b).slice(0, 32),
      originalSampleDescriptionIndices: [...new Set(originalSampleDescriptions.filter(value => Number.isInteger(value) && value >= 0 && value <= 65535))].sort((a, b) => a - b).slice(0, 32) };
    for (const destination of [file, file.replace(/\.json$/, nvdec ? '-nvdec.json' : '-software.json')]) {
      const temporary = destination + '.tmp-' + process.pid + '-' + crypto.randomBytes(8).toString('hex');
      try { const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); try { fs.writeFileSync(fd, JSON.stringify(result) + '\n'); } finally { fs.closeSync(fd); } fs.renameSync(temporary, destination); }
      catch { try { fs.unlinkSync(temporary); } catch {} }
    }
  };
}

function ffmpegVideoPlan({ raw = null, init, requestedDecoder = 'software', fallback = false, loglevel = 'error', frameRate = 24 } = {}) {
  const codec = !raw && compressedVideoCodec(init);
  const nvdec = !raw && requestedDecoder === 'nvdec' && !fallback && (codec === 'h264' || codec === 'hevc');
  const input = raw ? ['-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-video_size', raw.w + 'x' + raw.h, '-framerate', String(frameRate)] : [...(nvdec ? ['-hwaccel', 'cuda', '-c:v', codec + '_cuvid'] : []), '-f', 'mp4'];
  return { nvdec, codec, args: ['-hide_banner', '-loglevel', loglevel, ...input, '-i', 'pipe:0', ...(!raw ? ['-map', '0:v:0'] : []), '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'] };
}

const DECODER_PATHS = new Set(['CDM_I420_GPU', 'CDM_FFMPEG_RGBA', 'FFMPEG_NVDEC', 'FFMPEG_SOFTWARE']);
function decoderTelemetry(runtimeDir, index) {
  const file = runtimeDir && Number.isInteger(index) && index >= 0 ? path.join(runtimeDir, 'media-decoder-' + index + '.json') : null;
  return state => {
    if (!file || !DECODER_PATHS.has(state.decoderPath)) return;
    const result = { schemaVersion: 1, updatedAt: new Date().toISOString(), decoderPath: state.decoderPath,
      requestedDecoder: state.requestedDecoder === 'nvdec' ? 'nvdec' : 'software',
      actualDecoder: ['cdm', 'nvdec', 'software'].includes(state.actualDecoder) ? state.actualDecoder : 'unknown',
      frameFormat: state.frameFormat === 'i420' ? 'i420' : 'rgba', fallback: state.fallback === true,
      status: ['starting', 'playing', 'failed'].includes(state.status) ? state.status : 'playing' };
    if (['CDM_DECRYPT_FAILED', 'CDM_DECODE_FAILED', 'FFMPEG_DECODE_FAILED', 'VIDEO_PIPELINE_FAILED'].includes(state.failureCode)) result.failureCode = state.failureCode;
    const temporary = file + '.tmp-' + process.pid;
    try {
      const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, JSON.stringify(result) + '\n'); } finally { fs.closeSync(fd); }
      fs.renameSync(temporary, file);
    } catch { try { fs.unlinkSync(temporary); } catch {} }
  };
}

module.exports = { MAX_DIMENSION, MAX_PAYLOAD_BYTES, frameLayout, cdmI420Frames, frameHeader, writeVideoFrame, compressedVideoCodec, mp4VideoMetadata, fragmentSampleDescriptions, mp4MediaFacts, classifyFfmpegErrors, decodeFailureReporter, ffmpegVideoPlan, decoderTelemetry };
