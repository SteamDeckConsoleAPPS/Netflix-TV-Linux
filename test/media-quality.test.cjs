const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sourceTimeRange, qualityTelemetry } = require('../src/runtime/media-quality.cjs');
const { recordPlaybackRepresentations, recordPlaybackSelection } = require('../src/core/playback-metrics.cjs');
const { instrumentMediaOffers, instrumentMediaSelection } = require('../src/runtime/media-offers.cjs');

function u32(...values) { const result = Buffer.alloc(values.length * 4); values.forEach((value, i) => result.writeUInt32BE(value >>> 0, i * 4)); return result; }
function box(type, ...parts) { const data = Buffer.concat(parts); return Buffer.concat([u32(data.length + 8), Buffer.from(type), data]); }
function init(kind, scale, duration = 0) {
  return box('moov', box('trak', box('tkhd', u32(0, 0, 0, 1, 0, 0)), box('mdia', box('mdhd', u32(0, 0, 0, scale, 0)), box('hdlr', u32(0, 0), Buffer.from(kind === 'video' ? 'vide' : 'soun')))), box('mvex', box('trex', u32(0, 1, 1, duration, 0, 0))));
}
function segment(start, durations = [1000, 1000], composition = null, useDefault = false) {
  const flags = (useDefault ? 0 : 0x100) | (composition ? 0x800 : 0);
  return box('moof', box('traf', box('tfhd', u32(0, 1)), box('tfdt', u32(0, start)), box('trun', u32((composition ? 0x1000000 : 0) | flags, durations.length), ...durations.map((duration, i) => u32(...(useDefault ? [] : [duration]), ...(composition ? [composition[i]] : []))))));
}
const part = (data, off) => ({ kind: 'data', data, off });
function range(video, audio, positionMs) {
  const buffers = new Map([[1, { type: 'video', parts: video }]]);
  if (audio) buffers.set(2, { type: 'audio', parts: audio });
  return sourceTimeRange({ buffers: [...buffers.keys()] }, buffers, positionMs);
}

test('buffer range uses native millisecond PTS, exact durations and timestamp offset', () => {
  assert.deepEqual(range([part(init('video', 90000)), part(segment(90000, [45000, 45000]), [3000, 1000])]), { success: true, startPts: 4000, endPts: 5000 });
});

test('buffer gaps remain separate and current position selects its contiguous interval', () => {
  const parts = [part(init('video', 1000)), part(segment(0)), part(segment(5000))];
  assert.deepEqual(range(parts), { success: true, startPts: 0, endPts: 2000 });
  assert.deepEqual(range(parts, null, 5500), { success: true, startPts: 5000, endPts: 7000 });
});

test('buffer reports only overlap between required audio and video', () => {
  assert.deepEqual(range([part(init('video', 1000)), part(segment(1000))], [part(init('audio', 48000)), part(segment(96000, [48000, 48000]))]), { success: true, startPts: 2000, endPts: 3000 });
});

test('default sample duration and signed composition offsets are honored', () => {
  assert.deepEqual(range([part(init('video', 1000, 500)), part(segment(1000, [0, 0], [-500, -500], true))]), { success: true, startPts: 500, endPts: 1500 });
});

test('unknown, pending or malformed samples do not produce invented ranges', () => {
  assert.deepEqual(range([part(init('video', 1000)), part(segment(0, [0], null, true))]), { success: false });
  assert.deepEqual(range([part(init('video', 1000)), { kind: 'req', req: {} }, part(segment(0))]), { success: false });
  assert.deepEqual(range([part(init('video', 1000)), part(segment(0).subarray(0, 24))]), { success: false });
  assert.deepEqual(sourceTimeRange(null, new Map()), { success: false });
});

test('bounded large default-duration runs do not exceed the argument spread limit', () => {
  const run = count => box('moof', box('traf', box('tfhd', u32(0, 1)), box('tfdt', u32(0, 0)), box('trun', u32(0, count))));
  assert.deepEqual(range([part(init('video', 1000, 1)), part(run(200000))]), { success: true, startPts: 0, endPts: 200000 });
  assert.deepEqual(range([part(init('video', 1000, 1)), part(run(1000001))]), { success: false });
});

test('quality counters retain decoded source dimensions and persist no media data', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflix-quality-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const quality = qualityTelemetry(dir, 0);
  quality.decoded({ w: 768, h: 432, url: 'secret' }); quality.decoded({ w: 768, h: 432 }); quality.submitted(); quality.dropped(); quality.flush();
  const file = path.join(dir, 'media-quality-0.json'), result = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual({ ...result, updatedAt: null }, { schemaVersion: 1, updatedAt: null, width: 768, height: 432, decodedFrames: 2, submittedFrames: 1, droppedFrames: 1 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  quality.reset(); quality.flush(); assert.equal(JSON.parse(fs.readFileSync(file)).decodedFrames, 0);
});

test('manifest telemetry whitelists numeric video offers and normalized codecs only', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflix-offer-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stream = { res_w: 1920, res_h: 1080, bitrate: 5000, content_profile: 'playready-h264hpl40-dash', urls: ['private'], license: 'private', titleId: 'private' };
  recordPlaybackRepresentations(dir, [{ streams: [stream, stream, { ...stream, res_h: NaN }, { ...stream, res_w: '1920' }] }]);
  const file = path.join(dir, 'playback-offer.json'), result = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(result.representations, [{ width: 1920, height: 1080, bitsPerSecond: 5000000, codec: 'h264' }]);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('selected video telemetry keeps original bps and never serializes the selection event', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflix-selection-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  recordPlaybackSelection(dir, { frameWidth: 768, frameHeight: 432, bitsPerSecond: 1100000, profile: 'playready-h264hpl30-dash', manifest: { token: 'private' }, url: 'private', streamId: 'private' });
  const file = path.join(dir, 'playback-selection.json'), result = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(result.selection, { width: 768, height: 432, bitsPerSecond: 1100000, codec: 'h264' });
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // Audio notifications and malformed records must not overwrite the latest video selection.
  recordPlaybackSelection(dir, { bitsPerSecond: 128000, profile: 'heaac-2-dash' });
  recordPlaybackSelection(dir, { frameWidth: '1920', frameHeight: 1080, bitsPerSecond: 5000000 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), result);
});

test('selection source hook is guarded, preserves offer instrumentation and passes only normalized streamInfo', () => {
  const source = 'var q=l?l.getLdlResolutionLimit():void 0;var o=eF(a,n),u=!1,l=null==o?void 0:o.profile;l&&(u=S.A.isHDR(l));';
  const instrumented = instrumentMediaSelection(instrumentMediaOffers(source));
  const captured = [];
  require('node:vm').runInNewContext(instrumented, { l: null, e: { video_tracks: [{ streams: [] }] }, a: {}, n: 1, eF: () => ({ frameWidth: 768, frameHeight: 432, bitsPerSecond: 1100000 }), S: { A: { isHDR: () => false } }, __recordPlaybackRepresentations: tracks => captured.push(tracks), __recordPlaybackSelection: info => captured.push(info) });
  assert.equal(captured.length, 2);
  assert.equal(captured[1].frameWidth, 768);
  assert.equal(instrumentMediaSelection('unknown build'), 'unknown build');
  assert.equal(instrumentMediaSelection(source + source), source + source);
});
