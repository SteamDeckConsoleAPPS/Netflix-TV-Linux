'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mediaPerformance } = require('../src/runtime/media-performance.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflix-performance-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let time = 0;
  const api = mediaPerformance(dir, 0, { now: () => time, wallNow: () => 1800000000000 + time, autoTimer: false });
  t.after(() => api.dispose());
  return { dir, api, advance(milliseconds) { time += milliseconds; }, file: path.join(dir, 'media-performance-0.json') };
}

test('rolling performance distinguishes decoded and submitted cadence without video or account fields', t => {
  const f = fixture(t); f.api.state('playing'); f.api.sourceFps(25);
  for (let frame = 0; frame < 250; frame++) { f.advance(40); f.api.count('decodedFrames'); if (frame % 25) f.api.submitted(); else f.api.count('droppedFrames'); f.api.gauge('presentationQueueFrames', frame % 6); }
  f.api.timing('cdmBatchMs', 3); f.api.timing('cdmBatchMs', 7); f.api.count('cdmBatches', 2); f.api.timing('frameIoMs', 1.5);
  f.api.count('privateAccount', 1); f.api.gauge('privateUrl', 1); f.api.timing('secret', 1); f.api.hold('private'); f.api.state('private'); f.api.flush();
  const text = fs.readFileSync(f.file, 'utf8'), result = JSON.parse(text);
  assert.equal(result.windowMilliseconds, 10000); assert.equal(result.expectedFps, 25); assert.equal(result.decodedFps, 25); assert.equal(result.submittedFps, 24);
  assert.equal(result.counters.droppedFrames, 10); assert.equal(result.timings.cdmBatchMs.meanMs, 5); assert.equal(result.timings.cdmBatchMs.maxMs, 7);
  assert.equal(result.timings.submissionGapMs.maxMs, 80); assert.equal(result.gauges.presentationQueueFrames.max, 5);
  assert.equal(text.includes('private'), false); assert.equal(text.includes('secret'), false); assert.equal(text.includes(f.dir), false); assert.ok(text.length < 16384);
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
});

test('old samples expire from the bounded ten-second window and state exposes pauses', t => {
  const f = fixture(t); f.api.state('playing'); f.api.count('decodedFrames', 25); f.api.count('reanchors');
  f.advance(12000); f.api.state('paused'); const result = f.api.snapshot();
  assert.equal(result.state, 'paused'); assert.equal(result.counters.decodedFrames, 0); assert.equal(result.counters.reanchors, 0); assert.equal(result.decodedFps, 0);
  assert.equal(result.windowPrecisionMs, 500);
  f.api.reset(); f.advance(1000); f.api.count('decodedFrames', 25); assert.equal(f.api.snapshot().decodedFps, 25);
});

test('hold duration and event-loop delay are monotonic, bounded measurements with fixed reasons', t => {
  const f = fixture(t); f.api.reset(); f.api.state('playing'); f.api.hold('VIDEO_STARVED');
  f.advance(350); f.api.tick(); assert.equal(f.api.snapshot().timings.eventLoopLagMs.maxMs, 250);
  f.advance(650); assert.equal(f.api.snapshot().currentHoldMilliseconds, 1000);
  f.api.releaseHold(); f.api.timing('cdmBatchMs', NaN); f.api.timing('frameIoMs', -1); f.api.gauge('bufferAudioSeconds', 1e9);
  const result = f.api.snapshot(); assert.equal(result.holding, false); assert.equal(result.currentHoldReason, null); assert.equal(result.timings.holdMs.maxMs, 1000); assert.equal(result.holdReasons.VIDEO_STARVED, 1);
  assert.equal(result.timings.cdmBatchMs, undefined); assert.equal(result.gauges.bufferAudioSeconds, undefined);
});

test('periodic writes are limited to two seconds while explicit lifecycle flushes remain available', t => {
  const f = fixture(t); f.api.state('playing'); const first = fs.readFileSync(f.file, 'utf8');
  f.advance(1000); f.api.count('decodedFrames'); f.api.tick(); assert.equal(fs.readFileSync(f.file, 'utf8'), first);
  f.advance(1000); f.api.tick(); assert.equal(JSON.parse(fs.readFileSync(f.file)).counters.decodedFrames, 1);
  f.api.state('closed'); assert.equal(JSON.parse(fs.readFileSync(f.file)).state, 'closed');
  assert.deepEqual(fs.readdirSync(f.dir), ['media-performance-0.json']);
});

test('an unsafe telemetry directory is never used for output', t => {
  const f = fixture(t), unsafe = path.join(f.dir, 'unsafe'); fs.mkdirSync(unsafe, { mode: 0o755 });
  const api = mediaPerformance(unsafe, 1, { autoTimer: false }); api.count('decodedFrames'); api.flush(); api.dispose();
  assert.deepEqual(fs.readdirSync(unsafe), []);
});
