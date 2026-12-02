'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { instrumentBufferPolicy, createBufferPolicyTelemetry } = require('../src/runtime/buffer-policy.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-buffer-policy-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let time = 1700000000000, scheduled, cancelled = false;
  const telemetry = createBufferPolicyTelemetry(directory, { now: () => time, schedule(fn, interval) { assert.equal(interval, 2000); scheduled = fn; return { unref() {} }; }, cancel() { cancelled = true; } });
  t.after(() => telemetry.close());
  return { directory, telemetry, tick: () => scheduled(), setTime(value) { time = value; }, getTime: () => time, cancelled: () => cancelled, read: () => JSON.parse(fs.readFileSync(path.join(directory, 'buffer-policy.json'), 'utf8')) };
}
const sample = () => ({ capacityBytes: 64 * 1024 * 1024, bitrateKbps: 6300, mediaRate: 1.5, minRequiredBufferMs: 20000, skipbackMs: 2000, fittable: true });

test('instrumentation leaves every unsupported source untouched', () => {
  const source = '(function(){return true;})';
  assert.equal(instrumentBufferPolicy(source), source);
  assert.equal(instrumentBufferPolicy(null), null);
});

test('telemetry emits only bounded scalar policy fields through its scheduled private writer', t => {
  const f = fixture(t);
  assert.equal(f.telemetry.record({ ...sample(), titleId: 'private-title', url: 'https://private', license: 'private-license' }), true);
  f.tick();
  const report = f.read();
  assert.deepEqual(report.observations, [{ ...sample(), ageMs: 0 }]);
  assert.equal(report.windowMs, 10000);
  const file = path.join(f.directory, 'buffer-policy.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /private|titleId|license|https/);
});

test('duplicate observations refresh their age and storage retains at most 32 distinct recent values', t => {
  const f = fixture(t);
  for (let n = 0; n < 40; n++) f.telemetry.record({ ...sample(), bitrateKbps: n });
  f.telemetry.record({ ...sample(), bitrateKbps: 39 });
  f.tick();
  assert.equal(f.read().observations.length, 32);
  assert.equal(f.read().observations[0].bitrateKbps, 8);
  f.setTime(f.getTime() + 9000);
  f.telemetry.record({ ...sample(), bitrateKbps: 39 });
  f.setTime(f.getTime() + 2000); f.tick();
  assert.deepEqual(f.read().observations, [{ ...sample(), bitrateKbps: 39, ageMs: 2000 }]);
  f.setTime(f.getTime() + 10001); f.tick();
  assert.deepEqual(f.read().observations, []);
});

test('invalid fields, inherited values and getters cannot enter telemetry', t => {
  const f = fixture(t);
  const invalid = [null, [], {}, Object.create(sample()), { ...sample(), capacityBytes: Infinity }, { ...sample(), bitrateKbps: '6300' }, { ...sample(), mediaRate: -1 }, { ...sample(), skipbackMs: 3600001 }, { ...sample(), fittable: 1 }];
  const getter = sample(); Object.defineProperty(getter, 'capacityBytes', { get() { throw Error('private'); } }); invalid.push(getter);
  for (const value of invalid) assert.equal(f.telemetry.record(value), false);
  f.tick(); assert.deepEqual(f.read().observations, []);
});

test('unsafe directories are disabled and close flushes once then stops recording', t => {
  const f = fixture(t);
  const unsafe = path.join(f.directory, 'unsafe'); fs.mkdirSync(unsafe, { mode: 0o755 });
  const disabled = createBufferPolicyTelemetry(unsafe);
  assert.equal(disabled.record(sample()), false); assert.equal(disabled.flush(), false); disabled.close();
  f.telemetry.record(sample()); f.telemetry.close();
  assert.equal(f.cancelled(), true); assert.equal(f.read().observations.length, 1);
  assert.equal(f.telemetry.record(sample()), false); assert.equal(f.telemetry.flush(), false);
});

test('exact original function retains threshold, nullish behavior and evaluation order', { skip: !process.env.NETFLIX_TV_CONTRACT_NRDJS }, () => {
  const source = fs.readFileSync(process.env.NETFLIX_TV_CONTRACT_NRDJS, 'utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'), '771380635aad435385804fa361e49a2606b9c37c6b57702351881f6737a8cdff');
  const instrumented = instrumentBufferPolicy(source); assert.notEqual(instrumented, source);
  assert.equal(instrumentBufferPolicy(source + '\n'), source + '\n');
  const functionText = input => { const start = input.indexOf('i.calculateFittability=function(){var e,t'); const end = input.indexOf(',i.getProbeUrl', start); assert.ok(start >= 0 && end > start); return input.slice(start, end).split('=').slice(1).join('='); };
  const original = vm.runInNewContext('(' + functionText(source) + ')');
  const records = [], context = { __recordBufferPolicy(value) { records.push(value); } };
  const patched = vm.runInNewContext('(' + functionText(instrumented) + ')', context);
  function inputs(capacity, skipback, seen) {
    const config = {}; Object.defineProperties(config, { mediaRate: { get() { seen.push('rate'); return 1.5; } }, minRequiredBuffer: { get() { seen.push('minimum'); return 20000; } } });
    return { get _config() { seen.push('config'); return config; }, get bitrate() { seen.push('bitrate'); return 6300; }, get viewable() { seen.push('viewable'); return skipback === null ? null : { skipbackConfiguration: { ms: skipback } }; }, get capacity() { seen.push('capacity'); return capacity; } };
  }
  for (const skipback of [undefined, null, 0, 2000]) for (const capacity of [8 * 1024 * 1024, 23625000, 23625001, 64 * 1024 * 1024]) {
    const a = [], b = [];
    assert.equal(patched.call(inputs(capacity, skipback, b)), original.call(inputs(capacity, skipback, a)));
    assert.deepEqual(b, a);
    assert.equal(records.at(-1).capacityBytes, capacity);
    assert.equal(records.at(-1).skipbackMs, skipback || 0);
  }
  function coercionInput(seen) {
    let capacity = 1;
    return { _config: { mediaRate: { valueOf() { seen.push('rate-coercion'); capacity = 64 * 1024 * 1024; return 1.5; } }, minRequiredBuffer: 20000 }, bitrate: 6300, viewable: null, get capacity() { seen.push('capacity'); return capacity; } };
  }
  const a = [], b = [];
  assert.equal(patched.call(coercionInput(b)), original.call(coercionInput(a)));
  assert.deepEqual(b, a);
  context.__recordBufferPolicy = () => { throw Error('telemetry unavailable'); };
  assert.equal(patched.call(inputs(64 * 1024 * 1024, 0, [])), true);
});
