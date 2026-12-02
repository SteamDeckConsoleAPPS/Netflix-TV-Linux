'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readPlaybackStatus } = require('../src/core/playback-status.cjs');
const now = Date.parse('2026-12-02T12:00:00.000Z');
const recent = '2026-12-02T11:59:55.000Z';
const video = (width = 1920, height = 1080) => ({ width, height, bitsPerSecond: 6000000, codec: 'h264' });
function fixture(t) { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-playback-status-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true })); return directory; }
function save(directory, name, data) { fs.writeFileSync(path.join(directory, name), JSON.stringify({ schemaVersion: 1, updatedAt: recent, ...data }), { mode: 0o600 }); }

test('only whitelisted evidence is reported; secrets, title data and runtime paths never appear', t => {
  const dir = fixture(t), secret = 'fixture-private-value';
  save(dir, 'playback-offer.json', { representations: [{ ...video(), url: secret, title: secret }], account: secret });
  save(dir, 'playback-selection.json', { selection: { ...video(), token: secret }, rawPayload: secret });
  save(dir, 'media-quality-0.json', { width: 1920, height: 1080, decodedFrames: 100, submittedFrames: 98, droppedFrames: 1, license: secret });
  const result = readPlaybackStatus(dir, { now }), text = JSON.stringify(result);
  assert.equal(result.evidenceOnly, true); assert.equal(result.sameTitleCorrelation, false);
  assert.equal(result.offered.uhd, 'not-observed'); assert.equal(result.selected.uhd, 'not-observed'); assert.equal(result.decoded.uhd, 'not-observed');
  assert.equal(text.includes(secret), false); assert.equal(text.includes(dir), false);
  assert.deepEqual(Object.keys(result), ['schemaVersion', 'evidenceOnly', 'sameTitleCorrelation', 'generatedAt', 'maxAgeMs', 'offered', 'selected', 'decoded']);
  assert.deepEqual(result.offered.maximumRepresentation, video());
});

test('offered, selected and decoded UHD are independent observations', t => {
  const dir = fixture(t);
  save(dir, 'playback-offer.json', { representations: [video(), { ...video(3840, 2160), codec: 'av1' }] });
  save(dir, 'playback-selection.json', { selection: { ...video(3840, 2160), codec: 'av1' } });
  save(dir, 'media-quality-0.json', { width: 1920, height: 1080, decodedFrames: 100, submittedFrames: 99, droppedFrames: 0 });
  const result = readPlaybackStatus(dir, { now });
  assert.equal(result.offered.uhd, 'observed'); assert.equal(result.selected.uhd, 'observed'); assert.equal(result.decoded.uhd, 'not-observed');
  assert.equal(result.sameTitleCorrelation, false);
});

test('both minimum UHD dimensions must occur in the same representation', t => {
  const dir = fixture(t);
  save(dir, 'playback-offer.json', { representations: [video(3840, 1080), video(1920, 2160)] });
  save(dir, 'playback-selection.json', { selection: video(3840, 1080) });
  save(dir, 'media-quality-0.json', { width: 3840, height: 1080, decodedFrames: 1, submittedFrames: 1, droppedFrames: 0 });
  const result = readPlaybackStatus(dir, { now });
  for (const stage of ['offered', 'selected', 'decoded']) assert.equal(result[stage].uhd, 'not-observed');
  assert.equal(result.offered.uhdRepresentationCount, 0);
});

test('missing, empty, stale and future evidence never asserts UHD availability', t => {
  const dir = fixture(t), missing = readPlaybackStatus(dir, { now });
  assert.equal(missing.offered.state, 'missing'); assert.equal(missing.selected.uhd, 'unknown'); assert.equal(missing.decoded.uhd, 'unknown');
  save(dir, 'playback-offer.json', { representations: [] });
  save(dir, 'playback-selection.json', { updatedAt: '2026-12-02T11:00:00.000Z', selection: video(3840, 2160) });
  save(dir, 'media-quality-0.json', { updatedAt: '2026-12-02T12:01:00.000Z', width: 3840, height: 2160, decodedFrames: 1, submittedFrames: 1, droppedFrames: 0 });
  const result = readPlaybackStatus(dir, { now });
  assert.equal(result.offered.uhd, 'unknown'); assert.equal(result.selected.state, 'stale'); assert.equal(result.selected.uhd, 'unknown');
  assert.equal(result.selected.ageMs, 3600000); assert.equal(result.decoded.state, 'future'); assert.equal(result.decoded.uhd, 'unknown');
});

test('schemas, timestamps, numeric dimensions, codecs and counters are strict', t => {
  const dir = fixture(t);
  for (const data of [{ schemaVersion: 2, selection: video() }, { updatedAt: '2026-02-30T12:00:00.000Z', selection: video() }, { selection: { ...video(), width: '3840' } }, { selection: { ...video(), codec: 'secret-codec' } }, { selection: { ...video(), bitsPerSecond: Infinity } }]) {
    save(dir, 'playback-selection.json', data);
    assert.equal(readPlaybackStatus(dir, { now }).selected.state, 'invalid');
  }
  save(dir, 'media-quality-0.json', { width: 3840, height: 2160, decodedFrames: 1, submittedFrames: 2, droppedFrames: 0 });
  assert.equal(readPlaybackStatus(dir, { now }).decoded.uhd, 'unknown');
});

test('unsafe links, writable reports and oversized files are rejected without reading their content', t => {
  const dir = fixture(t), outside = path.join(dir, 'private-payload'); fs.writeFileSync(outside, 'fixture-private-value');
  fs.symlinkSync(outside, path.join(dir, 'playback-offer.json'));
  save(dir, 'playback-selection.json', { selection: video() }); fs.chmodSync(path.join(dir, 'playback-selection.json'), 0o666);
  fs.writeFileSync(path.join(dir, 'media-quality-0.json'), Buffer.alloc(128 * 1024 + 1), { mode: 0o600 });
  const result = readPlaybackStatus(dir, { now });
  for (const stage of ['offered', 'selected', 'decoded']) { assert.equal(result[stage].state, 'invalid'); assert.equal(result[stage].uhd, 'unknown'); }
  assert.equal(JSON.stringify(result).includes('fixture-private-value'), false);
});

test('CLI requires an explicit runtime, emits sanitized JSON and never changes the reports', t => {
  const dir = fixture(t), cli = path.join(__dirname, '../scripts/playback-status.mjs');
  save(dir, 'playback-selection.json', { selection: video() }); const file = path.join(dir, 'playback-selection.json'), before = fs.readFileSync(file);
  const success = spawnSync(process.execPath, [cli, '--runtime-dir', dir, '--max-age-ms', '60000'], { encoding: 'utf8' });
  assert.equal(success.status, 0); assert.equal(JSON.parse(success.stdout).evidenceOnly, true); assert.equal(success.stdout.includes(dir), false); assert.deepEqual(fs.readFileSync(file), before);
  const failure = spawnSync(process.execPath, [cli], { encoding: 'utf8' }); assert.equal(failure.status, 2); assert.equal(JSON.parse(failure.stderr).error, 'PLAYBACK_RUNTIME_REQUIRED');
  assert.equal(spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }).status, 0);
});
