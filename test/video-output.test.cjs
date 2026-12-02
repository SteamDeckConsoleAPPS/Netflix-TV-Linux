'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { PassThrough, Writable } = require('node:stream');
const cp = require('node:child_process');
const { frameLayout, cdmI420Frames, frameHeader, writeVideoFrame, compressedVideoCodec, mp4VideoMetadata, fragmentSampleDescriptions, mp4MediaFacts, classifyFfmpegErrors, decodeFailureReporter, ffmpegVideoPlan, decoderTelemetry } = require('../src/runtime/video-output.cjs');

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function until(predicate, milliseconds = 2000) {
  const end = Date.now() + milliseconds;
  while (Date.now() < end) { if (predicate()) return; await wait(10); }
  assert.fail('Timed out waiting for the media fixture.');
}
function directory(t) { const result = fs.mkdtempSync(path.join(os.tmpdir(), 'netflix-video-')); t.after(() => fs.rmSync(result, { recursive: true, force: true })); return result; }
function u32(...numbers) { const result = Buffer.alloc(numbers.length * 4); numbers.forEach((value, i) => result.writeUInt32BE(value >>> 0, i * 4)); return result; }
function box(type, ...parts) { const data = Buffer.concat(parts); return Buffer.concat([u32(data.length + 8), Buffer.from(type), data]); }
function initialization(codec = 'avc1', { encrypted = false, config = true, width = 4, height = 4 } = {}) {
  const fields = Buffer.alloc(78), dimensions = Buffer.alloc(8); dimensions.writeUInt32BE(width * 65536, 0); dimensions.writeUInt32BE(height * 65536, 4);
  fields.writeUInt16BE(width, 24); fields.writeUInt16BE(height, 26);
  const entry = box(encrypted ? 'encv' : codec, fields, ...(config ? [box(codec.startsWith('hv') || codec === 'hev1' ? 'hvcC' : 'avcC', Buffer.from([1, 100, 0, 40]))] : []));
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', box('trak', box('tkhd', Buffer.alloc(76), dimensions), box('mdia', box('mdhd', u32(0, 0, 0, 1000, 0)), box('hdlr', u32(0, 0), Buffer.from('vide')), box('minf', box('stbl', box('stsd', u32(0, 1), entry))))))]);
}
function fragment(count = 100, start = 0) { return Buffer.concat([box('moof', box('traf', box('tfhd', u32(0, 1)), box('tfdt', u32(0, start)), box('trun', u32(0, count)))), box('mdat', Buffer.alloc(count ? 16 : 0))]); }
function cdmPacket(width = 4, height = 4, value = 81) {
  const layout = frameLayout(width, height, 'i420'), header = u32(width, height), data = Buffer.alloc(layout.bytes, 128); data.fill(value, 0, layout.yBytes); return Buffer.concat([header, data]);
}

function fixtureClock() {
  let now = Date.now(), nextId = 0;
  const pending = new Map();
  function schedule(callback, delay, interval, args) {
    const timer = { id: ++nextId, at: now + Math.max(1, Number(delay) || 0), interval, callback, args,
      ref() { return this; }, unref() { return this; } };
    pending.set(timer.id, timer); return timer;
  }
  const cancel = timer => pending.delete(timer?.id);
  return {
    now: () => now,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [Math.floor(now)])); }
      static now() { return Math.floor(now); }
    },
    setTimeout: (callback, delay, ...args) => schedule(callback, delay, 0, args),
    clearTimeout: cancel,
    setInterval: (callback, delay, ...args) => schedule(callback, delay, Math.max(1, Number(delay) || 0), args),
    clearInterval: cancel,
    setImmediate,
    wait: delay => new Promise(resolve => schedule(resolve, delay, 0, [])),
    async advance(milliseconds) {
      const end = now + milliseconds;
      for (;;) {
        const timer = [...pending.values()].filter(item => item.at <= end)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!timer) { now = end; return; }
        now = timer.at; pending.delete(timer.id);
        if (timer.interval) { timer.at += timer.interval; pending.set(timer.id, timer); }
        timer.callback(...timer.args);
        // Flush the actual factory's asynchronous CDM/queue continuations before
        // advancing media time; CI scheduler stalls must not manufacture lateness.
        await new Promise(resolve => setImmediate(resolve));
      }
    }
  };
}

test('NTV1 is exact for odd I420 planes, while the RGBA header remains compatible', () => {
  assert.equal(frameLayout(3, 3, 'i420').bytes, 17);
  const header = frameHeader({ w: 3, h: 3 }, Buffer.alloc(17), 7, 'i420');
  assert.equal(header.length, 24); assert.equal(header.toString('ascii', 0, 4), 'NTV1');
  assert.deepEqual([4, 8, 12, 16, 20].map(at => header.readUInt32LE(at)), [3, 3, 7, 1, 1]);
  assert.deepEqual([...frameHeader({ w: 2, h: 2 }, Buffer.alloc(16), 5, 'rgba')], [...Buffer.from([2, 0, 0, 0, 2, 0, 0, 0, 5, 0, 0, 0])]);
  for (const dimensions of [[0, 4], [8192, 4], [1.5, 4]]) assert.throws(() => frameLayout(...dimensions, 'i420'));
  assert.throws(() => frameLayout(8191, 8191, 'rgba'));
  assert.throws(() => frameHeader({ w: 3, h: 3 }, Buffer.alloc(16), 1, 'i420'));
  assert.throws(() => frameHeader({ w: 3, h: 3 }, Buffer.alloc(17), 0, 'i420'));
});

test('CDM batches validate the entire packet and queue independent, immutable frame copies', () => {
  const original = Buffer.concat([cdmPacket(3, 3, 81), cdmPacket(4, 2, 145)]), frames = cdmI420Frames(original, 2);
  original.fill(0);
  assert.equal(frames[0].frame[0], 81); assert.equal(frames[1].frame[0], 145);
  frames[0].frame.fill(1); assert.equal(frames[1].frame[0], 145);
  assert.throws(() => cdmI420Frames(cdmPacket().subarray(0, -1)));
  assert.throws(() => cdmI420Frames(Buffer.concat([cdmPacket(), Buffer.from([0])])));
  assert.throws(() => cdmI420Frames(Buffer.concat([cdmPacket(), cdmPacket()]), 1));
  assert.throws(() => cdmI420Frames(Buffer.concat([u32(8192, 1), Buffer.alloc(8192)])));
});

test('atomic frame output is private and a malformed replacement leaves the valid frame intact', t => {
  const dir = directory(t), file = path.join(dir, 'gibbon_video_0.rgba'), data = Buffer.alloc(24, 128);
  writeVideoFrame(file, { w: 4, h: 4 }, data, 1, 'i420');
  const original = fs.readFileSync(file);
  assert.equal(original.length, 48); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => writeVideoFrame(file, { w: 4, h: 4 }, data.subarray(1), 2, 'i420'));
  assert.deepEqual(fs.readFileSync(file), original);
  const target = path.join(dir, 'unrelated'); fs.writeFileSync(target, 'preserve'); fs.unlinkSync(file); fs.symlinkSync(target, file);
  writeVideoFrame(file, { w: 4, h: 4 }, data, 3, 'i420');
  assert.equal(fs.readFileSync(target, 'utf8'), 'preserve'); assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['gibbon_video_0.rgba', 'unrelated']);
  fs.chmodSync(dir, 0o755); assert.throws(() => writeVideoFrame(file, { w: 4, h: 4 }, data, 4, 'i420')); fs.chmodSync(dir, 0o700);
});

test('NVDEC is forced only for a parsed compressed video codec and never for CDM raw frames', () => {
  for (const [entry, codec] of [['avc1', 'h264'], ['avc3', 'h264'], ['hvc1', 'hevc'], ['hev1', 'hevc']]) {
    const init = initialization(entry); assert.equal(compressedVideoCodec(init), codec);
    const plan = ffmpegVideoPlan({ init, requestedDecoder: 'nvdec' });
    assert.equal(plan.nvdec, true); assert.equal(plan.args[plan.args.indexOf('-c:v') + 1], codec + '_cuvid');
    assert.ok(plan.args.indexOf('-c:v') < plan.args.indexOf('-i'));
    assert.equal(ffmpegVideoPlan({ init, requestedDecoder: 'nvdec', fallback: true }).nvdec, false);
  }
  for (const init of [initialization('hvc1', { config: false }), box('mdat', Buffer.from('hvc1 hvcC')), initialization('vp09')]) assert.equal(ffmpegVideoPlan({ init, requestedDecoder: 'nvdec' }).nvdec, false);
  const raw = ffmpegVideoPlan({ raw: { w: 4, h: 4 }, requestedDecoder: 'nvdec', frameRate: 24 });
  assert.equal(raw.nvdec, false); assert.ok(raw.args.includes('yuv420p')); assert.equal(raw.args.includes('-c:v'), false);
});

test('sample descriptions preserve a valid nonfirst HEVC configuration and normalize only invalid indices', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/runtime/media.cjs'), 'utf8');
  const start = source.indexOf('function fixSdi('), end = source.indexOf('\nmodule.exports', start);
  const fix = vm.runInNewContext('(' + source.slice(start, end).trim() + ')', { Buffer });
  const fragment = index => box('moof', box('traf', box('tfhd', u32(2, 1, index)), box('trun', u32(0, 1))));
  const valid = fragment(2); assert.equal(fix(valid, 2), valid); assert.deepEqual(fragmentSampleDescriptions(fix(valid, 2)), [2]);
  const outOfRange = fragment(4); assert.deepEqual(fragmentSampleDescriptions(fix(outOfRange, 2)), [1]); assert.deepEqual(fragmentSampleDescriptions(outOfRange), [4]);
  assert.deepEqual(fragmentSampleDescriptions(fix(fragment(2), 1)), [1]);
  assert.deepEqual(fragmentSampleDescriptions(fix(fragment(0), 2)), [1]);
});

test('MP4 media detection distinguishes initialization, declarations and submitted sample bytes', () => {
  assert.deepEqual(mp4MediaFacts(initialization()), { sampleCount: 0, mediaBytes: 0 });
  assert.deepEqual(mp4MediaFacts(fragment(3)), { sampleCount: 3, mediaBytes: 16 });
  assert.deepEqual(mp4MediaFacts(box('moof', box('traf', box('trun', u32(0, 3))))), { sampleCount: 3, mediaBytes: 0 });
  assert.deepEqual(mp4MediaFacts(box('mdat', Buffer.alloc(20))), { sampleCount: 0, mediaBytes: 20 });
  assert.deepEqual(mp4MediaFacts(Buffer.from('private mdat trun')), { sampleCount: 0, mediaBytes: 0 });
});

test('FFmpeg diagnostics retain only bounded enums and MP4 table metadata, never raw errors or media fields', t => {
  const dir = directory(t), record = decodeFailureReporter(dir, 0), secret = 'https://private.invalid/token?account=secret';
  const errors = 'Cannot load libcuda.so.1 ' + secret + '\nInvalid NAL unit size\nCould not find codec parameters';
  assert.deepEqual(classifyFfmpegErrors(errors), ['CUDA_UNAVAILABLE', 'INVALID_NAL', 'CODEC_PARAMETERS']);
  const init = initialization('hvc1', { width: 1920, height: 1080 });
  assert.deepEqual(mp4VideoMetadata(init), { sampleDescriptionCount: 1, entries: [{ fourCC: 'hvc1', width: 1920, height: 1080, config: 'hvcC' }] });
  const seg = box('moof', box('traf', box('tfhd', u32(2, 1, 1))));
  record({ init, fragments: [seg], originalSampleDescriptions: [2, secret], stderr: errors, nvdec: true, exitCode: 1, completeFrames: 0, inputBytes: 1234, inputComplete: true, url: secret });
  record({ init, fragments: [seg], originalSampleDescriptions: [2], stderr: 'Invalid data found when processing input ' + secret, fallback: true, exitCode: 1, completeFrames: 0, inputBytes: 1234, inputComplete: true });
  for (const suffix of ['', '-nvdec', '-software']) {
    const file = path.join(dir, 'media-decode-failure-0' + suffix + '.json'), text = fs.readFileSync(file, 'utf8'), result = JSON.parse(text);
    assert.equal(text.includes(secret), false); assert.equal(text.includes('libcuda'), false); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(result.sampleDescriptionIndices, [1]); assert.deepEqual(result.originalSampleDescriptionIndices, [2]); assert.equal(result.initialization.entries[0].fourCC, 'hvc1');
  }
});

test('decoder reports whitelist requested/actual/fallback and never copy private fields', t => {
  const dir = directory(t), record = decoderTelemetry(dir, 0);
  record({ decoderPath: 'CDM_I420_GPU', requestedDecoder: 'nvdec', actualDecoder: 'cdm', frameFormat: 'i420', url: 'secret', title: 'secret', license: 'secret' });
  const file = path.join(dir, 'media-decoder-0.json'), result = JSON.parse(fs.readFileSync(file));
  assert.equal(JSON.stringify(result).includes('secret'), false); assert.equal(result.actualDecoder, 'cdm'); assert.equal(result.fallback, false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  record({ decoderPath: 'secret', actualDecoder: 'nvdec' }); assert.deepEqual(JSON.parse(fs.readFileSync(file)), result);
});

function mediaHarness(t, { direct = true, spawn, totalFrames = 100, delayedFrame = false, compressed = null, decryptFailure = false, fastDecoderTimeout = false, emptyInitOnly = false, truncatedCdmResponse = false, clock = null } = {}) {
  const dir = directory(t), frameDir = path.join(dir, 'frames'); fs.mkdirSync(frameDir, { mode: 0o700 });
  const source = path.resolve(__dirname, '../src/runtime/media.cjs'), realRequire = createRequire(source);
  const activity = { spawned: [], batches: [], generated: 0, errors: [], presentations: [] }, bridge = { OP: { SET_INIT: 5, DECRYPT: 6, VDEC_SEG: 8 } };
  bridge.call = async (op, args) => {
    if (op === 5) return { status: 0, rets: [args[1], Buffer.alloc(0), Buffer.from(decryptFailure ? '' : '4x4')] };
    if (op === 6 && decryptFailure) return { status: 1, rets: [Buffer.from('private error details must never enter the report')] };
    if (op === 8) {
      if (truncatedCdmResponse) return { status: 0, rets: [Buffer.concat([u32(4, 4), Buffer.alloc(1)]), Buffer.from('1,1')] };
      const start = +args[2], maximum = +args[3], count = Math.min(maximum, totalFrames - start); activity.batches.push(maximum); activity.generated += count;
      if (delayedFrame) await (clock ? clock.wait(60) : wait(60));
      return { status: 0, rets: [Buffer.concat(Array.from({ length: count }, (_, n) => cdmPacket(4, 4, 81 + ((start + n) % 80)))), Buffer.from((start + count) + ',' + (start + count < totalFrames ? '-1' : String(start + count)))] };
    }
    return { status: 0, rets: [args[1]] };
  };
  const environment = { ...process.env, NETFLIX_TV_FRAME_DIR: frameDir, NETFLIX_TV_RUNTIME_DIR: dir, NETFLIX_TV_FRAME_FORMAT: direct ? 'i420' : 'rgba', NETFLIX_TV_VIDEO_DECODER: 'nvdec', NOAVHOLD: '1' };
  for (const key of ['MEDIALOG', 'MEDIADUMP', 'FFLOG', 'OPENSTACK']) delete environment[key];
  const timers = clock || { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate };
  const sandbox = { module: { exports: {} }, Buffer, URL, console, ...(clock ? { Date: clock.Date } : {}), setTimeout: (callback, delay, ...args) => timers.setTimeout(callback, fastDecoderTimeout && delay === 12000 ? 30 : delay, ...args), clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval, setImmediate: timers.setImmediate, process: { env: environment, on() {}, exit() {}, getuid: process.getuid },
    require(name) { if (name === './cdmbridge.cjs') return bridge; if (name === './video-output.cjs') { const original = realRequire(name); return { ...original, writeVideoFrame(...args) { activity.presentations.push({ at: clock ? clock.now() : performance.now(), sequence: args[3], generated: activity.generated }); return original.writeVideoFrame(...args); } }; } if (name === '../core/paths.cjs') return { requireFrameDirectory: () => frameDir }; if (name === 'child_process') return { spawn(...args) { activity.spawned.push(args); if (spawn) return spawn(...args); throw new Error('The direct CDM path must not spawn FFmpeg.'); } }; return realRequire(name); } };
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), sandbox, { filename: source });
  const ctx = { mlog() {}, mono: () => Date.now(), logProxy(_name, object) { const events = new EventEmitter(); object.emit = events.emit.bind(events); object.addListener = events.addListener.bind(events); object.removeListener = events.removeListener.bind(events); return object; } };
  const media = sandbox.module.exports(ctx); t.after(() => media.closeAll());
  return { dir, frameDir, activity, media, async start(encrypted = true) {
    const player = await new Promise(resolve => media.factory.createPlayer(0, result => resolve(result.player)));
    player.addListener('error', error => activity.errors.push(error));
    player.open({ videoAttributes: { frameRateValue: 24, frameRateScale: 1 } });
    const sid = media.base.createMediaSource(null, player.path).sourceid, bid = media.base.createSourceBuffers(sid, [1]).bufferids[0];
    media.base.attachDataToSourceBuffer(compressed ? compressed.init : initialization('avc1', { encrypted }), sid, bid);
    if (!emptyInitOnly) media.base.attachDataToSourceBuffer(compressed ? compressed.fragment : fragment(totalFrames), sid, bid);
    media.base.endOfStream(bid); player.play();
    return { player, sid, bid, file: path.join(frameDir, 'gibbon_video_0.rgba') };
  } };
}

test('actual media chain presents direct CDM I420 without FFmpeg and bounds decoding while paused', async t => {
  const fixture = mediaHarness(t), { player, file } = await fixture.start();
  await until(() => fs.existsSync(file)); player.pause();
  const first = fs.readFileSync(file), sequence = first.readUInt32LE(12);
  assert.equal(first.toString('ascii', 0, 4), 'NTV1'); assert.equal(first.length, 48);
  await wait(160);
  assert.equal(fs.readFileSync(file).readUInt32LE(12), sequence);
  assert.ok(fixture.activity.generated <= sequence + 10, 'Only six presentation frames and four pending CDM frames may be retained.');
  assert.ok(fixture.activity.batches.every(maximum => maximum >= 1 && maximum <= 4));
  assert.equal(fixture.activity.spawned.length, 0);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-decoder-0.json'))); assert.equal(report.decoderPath, 'CDM_I420_GPU'); assert.equal(report.actualDecoder, 'cdm');
  player.unpause(); await until(() => fs.readFileSync(file).readUInt32LE(12) > sequence);
  player.close(); const generated = fixture.activity.generated; await wait(100); assert.equal(fixture.activity.generated, generated); assert.equal(fs.existsSync(file), false);
});

test('paced direct playback decodes full batches of four without increasing queue bounds or bursting output', async t => {
  const clock = fixtureClock();
  const fixture = mediaHarness(t, { totalFrames: 48, delayedFrame: true, clock }), { player } = await fixture.start();
  let ended = false, eventLoopTicks = 0;
  let heartbeat;
  const beat = () => { eventLoopTicks++; heartbeat = setImmediate(beat); };
  heartbeat = setImmediate(beat); t.after(() => clearImmediate(heartbeat));
  player.addListener('endofstream', () => { ended = true; });
  for (let elapsed = 0; !ended && elapsed < 5000; elapsed += 10) await clock.advance(10);
  assert.equal(ended, true, 'All queued frames must reach EOS within five seconds of media time.');
  const frames = fixture.activity.presentations;
  assert.equal(frames.length, 48); assert.equal(fixture.activity.batches.length, 12);
  assert.ok(fixture.activity.batches.every(size => size === 4));
  assert.ok(frames.every(frame => frame.generated - frame.sequence <= 10), 'The six presentation plus four pending decoded frames remain bounded.');
  assert.ok(frames[5].at - frames[0].at >= 150, 'A batch is presented on the media clock, not as a burst.');
  assert.ok(frames.at(-1).at - frames[0].at >= 1800, 'Forty-eight frames retain their 24fps presentation pacing.');
  assert.ok(eventLoopTicks >= 50, 'Waiting on a CDM refill yields to the UI event loop.');
  assert.equal(fixture.activity.errors.length, 0); assert.equal(fixture.activity.spawned.length, 0);
});

test('actual seek discards queued and in-flight frames instead of restoring the old position', async t => {
  const fixture = mediaHarness(t, { delayedFrame: true }), { player, bid, file } = await fixture.start();
  await until(() => fixture.activity.batches.length > 0);
  player.swim({ pts: 30000, absolute: true });
  assert.equal(player.__curPts, 30000); assert.equal(fixture.media.base._buffers.get(bid).parts.length, 0);
  await wait(200); assert.equal(fs.existsSync(file), false); assert.equal(fixture.activity.batches.length, 1);
});

test('destroying an active source discards its pending CDM response and owned buffers', async t => {
  const fixture = mediaHarness(t, { delayedFrame: true }), { player, sid, bid, file } = await fixture.start();
  await until(() => fixture.activity.batches.length > 0);
  fixture.media.base.destroyMediaSource(sid);
  assert.equal(player.state, 2); assert.equal(fixture.media.base._buffers.has(bid), false);
  await wait(180); assert.equal(fs.existsSync(file), false); assert.equal(fixture.activity.batches.length, 1); assert.equal(fixture.activity.errors.length, 0);
});

test('an actual pipeline exception stores its safe phase and validator location without raw details', async t => {
  const fixture = mediaHarness(t, { truncatedCdmResponse: true }), { player, file } = await fixture.start();
  await until(() => player.state === 2);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-pipeline-failure-0.json')));
  assert.equal(report.phase, 'CDM_FRAME_PARSE'); assert.equal(report.classification, 'CDM_FRAME_TRUNCATED'); assert.equal(report.source.file, 'video-output.cjs'); assert.ok(report.source.line > 0);
  assert.equal(fs.existsSync(file), false); assert.equal(fixture.activity.errors.length, 1);
});

test('direct end-of-stream is emitted after its final queued frame has been presented', async t => {
  const fixture = mediaHarness(t, { totalFrames: 3 }), { player, file } = await fixture.start(); let lastSequence = 0;
  player.addListener('endofstream', () => { lastSequence = fs.readFileSync(file).readUInt32LE(12); });
  await until(() => lastSequence > 0); assert.equal(lastSequence, 3); assert.equal(fixture.activity.generated, 3);
  player.pause();
  const performance = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-performance-0.json')));
  assert.equal(performance.state, 'paused'); assert.equal(performance.counters.decodedFrames, 3); assert.equal(performance.counters.submittedFrames, 3);
  assert.equal(performance.counters.nativeDecodedFrames, 3); assert.equal(performance.counters.cdmBatches, 1); assert.equal(performance.counters.decoderStarts, 0);
  assert.equal(performance.timings.frameIoMs.count, 3); assert.equal(performance.timings.cdmBatchMs.count, 1);
});

function simulatedDecoder(behavior) {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { setImmediate(() => child.emit('exit', -1, 'SIGKILL')); return true; };
  child.stdin = new Writable({ write(_data, _encoding, callback) { callback(); }, final(callback) { callback(); setImmediate(() => behavior(child)); } });
  return child;
}
test('NVDEC rejection replays a compressed segment once in software before any output', async t => {
  let spawned = 0;
  const fixture = mediaHarness(t, { direct: false, totalFrames: 1, spawn: (_binary, args) => simulatedDecoder(child => {
    if (++spawned === 1) { assert.ok(args.includes('h264_cuvid')); child.emit('exit', 1, null); }
    else { assert.equal(args.includes('h264_cuvid'), false); child.stdout.end(Buffer.alloc(4 * 4 * 4, 128)); child.emit('exit', 0, null); }
  }) });
  const { file } = await fixture.start(false); await until(() => fs.existsSync(file));
  assert.equal(fixture.activity.spawned.length, 2); assert.equal(fs.readFileSync(file).length, 12 + 64);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-decoder-0.json')));
  assert.equal(report.requestedDecoder, 'nvdec'); assert.equal(report.actualDecoder, 'software'); assert.equal(report.fallback, true);
});

test('a stalled NVDEC attempt is bounded and does not retry when its software fallback fails', async t => {
  let spawned = 0;
  const fixture = mediaHarness(t, { direct: false, totalFrames: 1, fastDecoderTimeout: true, spawn: () => simulatedDecoder(child => {
    if (++spawned > 1) child.emit('exit', 1, null);
  }) });
  const { player, file } = await fixture.start(false);
  await until(() => player.state === 2);
  assert.equal(fixture.activity.spawned.length, 2); assert.equal(fs.existsSync(file), false);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-decoder-0.json')));
  assert.equal(report.status, 'failed'); assert.equal(report.failureCode, 'FFMPEG_DECODE_FAILED'); assert.equal(report.fallback, true);
  assert.equal(fixture.activity.errors[0].stack[0].errorcode, 'NFErr_MC_DevicePlaybackError');
});

test('a decoder failure after a complete frame does not replay frames through a fallback', async t => {
  const fixture = mediaHarness(t, { direct: false, totalFrames: 1, spawn: () => simulatedDecoder(child => { child.stdout.end(Buffer.alloc(64, 128)); child.emit('exit', 1, null); }) });
  const { file } = await fixture.start(false); await until(() => fs.existsSync(file));
  await wait(50); assert.equal(fixture.activity.spawned.length, 1);
});

test('an init-only preview EOS does not emit a global playback error', async t => {
  const fixture = mediaHarness(t, { direct: false, emptyInitOnly: true, spawn: () => simulatedDecoder(child => { child.stderr.end('Invalid data found when processing input'); child.emit('exit', 183, null); }) });
  const { player, file } = await fixture.start(false); let ended = false; player.addListener('endofstream', () => { ended = true; });
  await until(() => ended); assert.equal(fixture.activity.errors.length, 0); assert.equal(fs.existsSync(file), false); assert.notEqual(player.state, 2);
  const report = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-decode-failure-0.json'))); assert.equal(report.inputSampleCount, 0); assert.equal(report.inputMediaBytes, 0);
});

test('a late preview subprocess failure cannot poison its replacement CDM player', async t => {
  let oldProcess;
  const fixture = mediaHarness(t, { direct: true, emptyInitOnly: true, totalFrames: 3, spawn: () => { oldProcess = simulatedDecoder(() => {}); oldProcess.kill = () => true; return oldProcess; } });
  const { player, file } = await fixture.start(false); await until(() => oldProcess);
  player.open({ videoAttributes: { frameRateValue: 24, frameRateScale: 1 } });
  const sid = fixture.media.base.createMediaSource(null, player.path).sourceid, bid = fixture.media.base.createSourceBuffers(sid, [1]).bufferids[0];
  fixture.media.base.attachDataToSourceBuffer(initialization('avc1', { encrypted: true }), sid, bid);
  fixture.media.base.attachDataToSourceBuffer(fragment(3), sid, bid); fixture.media.base.endOfStream(bid); player.play();
  oldProcess.stderr.end('Invalid data found when processing input'); oldProcess.emit('exit', 183, null);
  oldProcess.stdout.end(Buffer.alloc(64, 128));
  await until(() => fs.existsSync(file) && fs.readFileSync(file).readUInt32LE(12) >= 3);
  assert.equal(fixture.activity.errors.length, 0); assert.notEqual(player.state, 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-decoder-0.json'))).decoderPath, 'CDM_I420_GPU');
});

test('CDM decryption failure stops the actual chain without forwarding encrypted fragments', async t => {
  const fixture = mediaHarness(t, { direct: false, decryptFailure: true, spawn: () => simulatedDecoder(() => {}) });
  const { player, file } = await fixture.start(); await until(() => player.state === 2);
  assert.equal(fs.existsSync(file), false);
  const written = fixture.activity.spawned[0]; assert.ok(written, 'Only the initialization may have reached the subprocess before failure.');
  const report = fs.readFileSync(path.join(fixture.dir, 'media-decoder-0.json'), 'utf8');
  assert.equal(JSON.parse(report).failureCode, 'CDM_DECRYPT_FAILED'); assert.equal(report.includes('private'), false);
  assert.equal(fixture.activity.errors.length, 1); assert.equal(fixture.activity.errors[0].type, 'error'); assert.equal(fixture.activity.errors[0].stack[0].errorcode, 'NFErr_DRMFailed');
});

function splitMovie(data) {
  let at = 0;
  while (at + 8 <= data.length) { const size = data.readUInt32BE(at); if (size < 8 || size > data.length - at) throw new Error('Invalid clear fixture.'); if (data.toString('ascii', at + 4, at + 8) === 'moof') return { init: data.subarray(0, at), fragment: data.subarray(at) }; at += size; }
  throw new Error('The clear fixture needs fragmented MP4.');
}

test('real clear H264 and HEVC8/10 MP4 fixtures pass through the actual compressed media factories', { skip: process.env.NETFLIX_TV_TEST_NVDEC !== '1' ? 'Opt in on a machine with measured NVDEC and the owned clear HEVC fixtures.' : false, timeout: 60000 }, async t => {
  const fixtureRoot = path.resolve(__dirname, '../assets/probe');
  const samples = [
    { name: 'h264', width: 128, height: 72, input: ['-f', 'lavfi', '-i', 'color=black:s=128x72:r=24', '-frames:v', '2', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p'] },
    { name: 'hevc8', width: 3840, height: 2160, input: ['-f', 'hevc', '-r', '24', '-i', path.join(fixtureRoot, 'hevc-main-4k.hevc'), '-c:v', 'copy'] },
    { name: 'hevc10', width: 3840, height: 2160, input: ['-f', 'hevc', '-r', '24', '-i', path.join(fixtureRoot, 'hevc-main10-4k.hevc'), '-c:v', 'copy'] },
  ];
  for (const sample of samples) await t.test(sample.name, async child => {
    const encoded = cp.spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...sample.input, '-an', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'], { maxBuffer: 8 * 1024 * 1024, timeout: 15000 });
    assert.equal(encoded.status, 0, 'Could not create the owned clear fixture.');
    const compressed = splitMovie(encoded.stdout), fixture = mediaHarness(child, { direct: false, compressed, totalFrames: 2, spawn: (...args) => cp.spawn(...args) });
    const { file } = await fixture.start(false);
    await until(() => fs.existsSync(file) && fs.readFileSync(file).readUInt32LE(8) >= 2, 20000);
    const frame = fs.readFileSync(file); assert.equal(frame.readUInt32LE(0), sample.width); assert.equal(frame.readUInt32LE(4), sample.height); assert.equal(frame.length, 12 + sample.width * sample.height * 4);
    const report = JSON.parse(fs.readFileSync(path.join(fixture.dir, 'media-decoder-0.json')));
    assert.equal(report.actualDecoder, 'nvdec'); assert.equal(report.fallback, false); assert.equal(report.status, 'playing');
  });
});
