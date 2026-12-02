'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

const WINDOW_MS = 10000, WRITE_MS = 2000, TICK_MS = 100;
const COUNTERS = new Set(['decodedFrames', 'submittedFrames', 'droppedFrames', 'reanchors', 'cdmBatches', 'nativeDecodedFrames', 'decoderStarts']);
const TIMINGS = new Set(['cdmBatchMs', 'ffmpegFirstFrameMs', 'ffmpegOutputGapMs', 'frameIoMs', 'submissionGapMs', 'lateFrameMs', 'eventLoopLagMs', 'holdMs']);
const GAUGES = new Set(['presentationQueueFrames', 'pendingRawFrames', 'bufferVideoSeconds', 'bufferAudioSeconds']);
const HOLD_REASONS = new Set(['INITIAL_BUFFER', 'VIDEO_STARVED', 'AUDIO_STARVED', 'OTHER']);
const STATES = new Set(['closed', 'opening', 'stopped', 'playing', 'paused', 'backgrounded']);
const rounded = value => Math.round(value * 1000) / 1000;

function mediaPerformance(runtimeDir, index, options = {}) {
  const now = options.now || (() => performance.now()), wallNow = options.wallNow || Date.now;
  const automatic = options.autoTimer !== false;
  let state = 'closed', startedAt = now(), buckets = new Map(), latestGauges = {}, expectedFps = null, lastSubmission = null, holdAt = null, holdReason = null, timer = null, nextTick = null, lastWrite = -Infinity;
  let file = null;
  if (runtimeDir && path.isAbsolute(runtimeDir) && Number.isInteger(index) && index >= 0) {
    try { const stat = fs.lstatSync(runtimeDir); if (stat.isDirectory() && !stat.isSymbolicLink() && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid())) file = path.join(runtimeDir, 'media-performance-' + index + '.json'); } catch {}
  }
  const bucket = at => {
    // Half-second buckets bound memory to 21 entries, including the current partial bucket.
    const key = Math.floor(at / 500);
    for (const old of buckets.keys()) if (old < key - 20) buckets.delete(old);
    let value = buckets.get(key);
    if (!value) { value = { counters: {}, timings: {}, gauges: {}, holds: {} }; buckets.set(key, value); }
    return value;
  };
  const count = (name, amount = 1) => {
    if (!COUNTERS.has(name) || !Number.isSafeInteger(amount) || amount < 0 || amount > 1000000) return;
    const values = bucket(now()).counters; values[name] = (values[name] || 0) + amount;
  };
  const timing = (name, milliseconds) => {
    if (!TIMINGS.has(name) || !Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > 3600000) return;
    const values = bucket(now()).timings, item = values[name] || (values[name] = { count: 0, sum: 0, max: 0 });
    item.count++; item.sum += milliseconds; item.max = Math.max(item.max, milliseconds);
  };
  const gauge = (name, value) => {
    if (!GAUGES.has(name) || !Number.isFinite(value) || value < -3600 || value > 3600 || ((name === 'presentationQueueFrames' || name === 'pendingRawFrames') && (!Number.isInteger(value) || value < 0))) return;
    const values = bucket(now()).gauges, item = values[name] || (values[name] = { count: 0, sum: 0, min: value, max: value });
    item.count++; item.sum += value; item.min = Math.min(item.min, value); item.max = Math.max(item.max, value); latestGauges[name] = value;
  };
  const snapshot = () => {
    const at = now(), windowMilliseconds = Math.max(0, Math.min(WINDOW_MS, at - startedAt)), earliest = Math.floor((at - WINDOW_MS) / 500), counters = {}, timings = {}, gauges = {}, holds = {};
    bucket(at);
    for (const name of COUNTERS) counters[name] = 0;
    for (const [key, values] of buckets) if (key >= earliest) {
      for (const [name, value] of Object.entries(values.counters)) counters[name] += value;
      for (const [name, value] of Object.entries(values.timings)) { const item = timings[name] || (timings[name] = { count: 0, sum: 0, max: 0 }); item.count += value.count; item.sum += value.sum; item.max = Math.max(item.max, value.max); }
      for (const [name, value] of Object.entries(values.gauges)) { const item = gauges[name] || (gauges[name] = { count: 0, sum: 0, min: value.min, max: value.max }); item.count += value.count; item.sum += value.sum; item.min = Math.min(item.min, value.min); item.max = Math.max(item.max, value.max); }
      for (const [reason, value] of Object.entries(values.holds)) holds[reason] = (holds[reason] || 0) + value;
    }
    const seconds = windowMilliseconds / 1000;
    return { schemaVersion: 1, updatedAt: new Date(wallNow()).toISOString(), windowMilliseconds: rounded(windowMilliseconds), windowPrecisionMs: 500, state, expectedFps,
      decodedFps: seconds > 0 ? rounded(counters.decodedFrames / seconds) : null, submittedFps: seconds > 0 ? rounded(counters.submittedFrames / seconds) : null,
      counters, timings: Object.fromEntries(Object.entries(timings).map(([name, value]) => [name, { count: value.count, meanMs: rounded(value.sum / value.count), maxMs: rounded(value.max) }])),
      gauges: Object.fromEntries(Object.entries(gauges).map(([name, value]) => [name, { last: rounded(latestGauges[name]), min: rounded(value.min), max: rounded(value.max), mean: rounded(value.sum / value.count) }])),
      holdReasons: holds, holding: holdAt !== null, currentHoldReason: holdReason, currentHoldMilliseconds: holdAt !== null ? rounded(Math.max(0, at - holdAt)) : 0 };
  };
  const flush = (force = true) => {
    const at = now(); if (!file || (!force && at - lastWrite < WRITE_MS)) return;
    lastWrite = at;
    const temporary = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
    try {
      const body = JSON.stringify(snapshot()) + '\n'; if (Buffer.byteLength(body) > 16384) return;
      const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, body); } finally { fs.closeSync(fd); }
      fs.renameSync(temporary, file);
    } catch { try { fs.unlinkSync(temporary); } catch {} }
  };
  const tick = () => { const at = now(); if (nextTick !== null) timing('eventLoopLagMs', Math.max(0, at - nextTick)); nextTick = at + TICK_MS; flush(false); };
  const api = {
    now, count, timing, gauge, snapshot, flush, tick,
    reset() { startedAt = now(); buckets = new Map(); latestGauges = {}; lastSubmission = null; holdAt = null; holdReason = null; nextTick = now() + TICK_MS; lastWrite = -Infinity; },
    state(next) {
      if (!STATES.has(next)) return; state = next;
      if (['opening', 'playing', 'paused'].includes(next)) { if (!timer && automatic) { nextTick = now() + TICK_MS; timer = setInterval(tick, TICK_MS); timer.unref(); } }
      else if (timer) { clearInterval(timer); timer = null; nextTick = null; }
      flush();
    },
    sourceFps(value) { if (Number.isFinite(value) && value > 0 && value <= 240) expectedFps = rounded(value); },
    submitted() {
      const at = now(); if (lastSubmission !== null) timing('submissionGapMs', Math.max(0, at - lastSubmission)); lastSubmission = at; count('submittedFrames');
    },
    hold(reason) { if (!HOLD_REASONS.has(reason) || holdAt !== null) return; holdAt = now(); holdReason = reason; const values = bucket(now()).holds; values[reason] = (values[reason] || 0) + 1; },
    releaseHold() { if (holdAt !== null) timing('holdMs', Math.max(0, now() - holdAt)); holdAt = null; holdReason = null; },
    dispose() { if (timer) clearInterval(timer); timer = null; nextTick = null; flush(); },
  };
  return api;
}
module.exports = { mediaPerformance };
