'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

const SOURCE_SHA256 = '771380635aad435385804fa361e49a2606b9c37c6b57702351881f6737a8cdff';
const ANCHOR = 'i.calculateFittability=function(){var e,t;return this._config.mediaRate*this.bitrate/8*(this._config.minRequiredBuffer+(null!=(e=null==(t=this.viewable)?void 0:t.skipbackConfiguration.ms)?e:0))<this.capacity}';
const PATCH = 'i.calculateFittability=function(){var e,t,__bpRate,__bpBitrate,__bpMin,__bpSkip,__bpCapacity,__bpResult=(__bpRate=this._config.mediaRate)*(__bpBitrate=this.bitrate)/8*((__bpMin=this._config.minRequiredBuffer)+(__bpSkip=(null!=(e=null==(t=this.viewable)?void 0:t.skipbackConfiguration.ms)?e:0)))<(__bpCapacity=this.capacity);try{if(typeof globalThis.__recordBufferPolicy==="function")globalThis.__recordBufferPolicy({capacityBytes:__bpCapacity,bitrateKbps:__bpBitrate,mediaRate:__bpRate,minRequiredBufferMs:__bpMin,skipbackMs:__bpSkip,fittable:__bpResult})}catch(__bpError){}return __bpResult}';

function instrumentBufferPolicy(source) {
  if (typeof source !== 'string' || createHash('sha256').update(source).digest('hex') !== SOURCE_SHA256 || source.split(ANCHOR).length !== 2) return source;
  return source.replace(ANCHOR, PATCH);
}

const WINDOW_MS = 10000;
const LIMIT = 32;
const BOUNDS = Object.freeze({ capacityBytes: 2 ** 31, bitrateKbps: 1000000, mediaRate: 16, minRequiredBufferMs: 3600000, skipbackMs: 3600000 });
function observation(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const result = {};
  try {
    for (const [field, maximum] of Object.entries(BOUNDS)) {
      const property = Object.getOwnPropertyDescriptor(input, field);
      const value = property && property.value;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maximum) return null;
      result[field] = value;
    }
    const property = Object.getOwnPropertyDescriptor(input, 'fittable');
    if (!property || typeof property.value !== 'boolean') return null;
    result.fittable = property.value;
  } catch { return null; }
  return result;
}

function createBufferPolicyTelemetry(runtimeDirectory, { now = Date.now, schedule = setInterval, cancel = clearInterval } = {}) {
  let directory = null, timer = null, closed = false;
  const observations = new Map();
  function safeDirectory() {
    try {
      const stat = fs.lstatSync(directory);
      return stat.isDirectory() && !stat.isSymbolicLink() && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid());
    } catch { return false; }
  }
  if (typeof runtimeDirectory === 'string' && path.isAbsolute(runtimeDirectory)) { directory = runtimeDirectory; if (!safeDirectory()) directory = null; }
  function prune(time) {
    for (const [key, value] of observations) if (time - value.seenAt > WINDOW_MS || time < value.seenAt) observations.delete(key);
  }
  function flush() {
    if (closed || !directory || !safeDirectory()) return false;
    const time = now();
    if (!Number.isFinite(time) || time < 0 || time > 8640000000000000) return false;
    prune(time);
    const report = { schemaVersion: 1, updatedAt: new Date(time).toISOString(), windowMs: WINDOW_MS, observations: [...observations.values()].map(item => ({ ...item.value, ageMs: time - item.seenAt })) };
    const temporary = path.join(directory, '.buffer-policy-' + process.pid + '-' + randomBytes(8).toString('hex'));
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      fs.writeFileSync(descriptor, JSON.stringify(report) + '\n');
      fs.closeSync(descriptor); descriptor = undefined;
      fs.renameSync(temporary, path.join(directory, 'buffer-policy.json'));
      return true;
    } catch { return false; }
    finally { if (descriptor !== undefined) try { fs.closeSync(descriptor); } catch {} try { fs.unlinkSync(temporary); } catch {} }
  }
  function record(input) {
    if (closed || !directory) return false;
    const value = observation(input), time = now();
    if (!value || !Number.isFinite(time) || time < 0 || time > 8640000000000000) return false;
    prune(time);
    const key = JSON.stringify(value);
    observations.delete(key); observations.set(key, { value, seenAt: time });
    while (observations.size > LIMIT) observations.delete(observations.keys().next().value);
    return true;
  }
  if (directory) { timer = schedule(flush, 2000); timer?.unref?.(); }
  return Object.freeze({ record, flush, close() { if (closed) return; flush(); closed = true; if (timer !== null) cancel(timer); observations.clear(); } });
}

module.exports = { instrumentBufferPolicy, createBufferPolicyTelemetry };
