'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflix-lifecycle-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending = new Set(), responses = [], appended = [], file = path.resolve(__dirname, '../src/runtime/media.cjs'), realRequire = createRequire(file);
  const transport = { get(_url, _options, callback) {
    const request = new EventEmitter(), response = new EventEmitter(); response.statusCode = 200; response.headers = {}; response.resume = response.destroy = () => {};
    request.setTimeout = () => {}; request.destroy = () => {}; responses.push(response); callback(response); return request;
  } };
  const sandbox = { module: { exports: {} }, Buffer, URL, console, setImmediate, setInterval, clearInterval,
    setTimeout(callback, delay) { let timer; timer = setTimeout(() => { pending.delete(timer); callback(); }, delay); if (delay === 20) pending.add(timer); return timer; },
    clearTimeout(timer) { pending.delete(timer); clearTimeout(timer); },
    process: { env: { NETFLIX_TV_FRAME_DIR: dir, NETFLIX_TV_RUNTIME_DIR: dir }, on() {}, exit() {}, getuid: process.getuid },
    require(name) { if (name === 'https' || name === 'http') return { ...realRequire(name), get: transport.get }; if (name === '../core/paths.cjs') return { requireFrameDirectory: () => dir }; return realRequire(name); } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
  const media = sandbox.module.exports({ mlog() {}, mono: Date.now, onAppend: id => appended.push(id), logProxy(_name, object) { const emitter = new EventEmitter(); object.emit = emitter.emit.bind(emitter); object.addListener = emitter.addListener.bind(emitter); return object; } });
  t.after(() => media.closeAll());
  const source = () => { const sid = media.base.createMediaSource(null, '/mediasourceplayer/0').sourceid, bid = media.base.createSourceBuffers(sid, [1]).bufferids[0]; return { sid, bid }; };
  const complete = (index = 0) => { responses[index].emit('data', Buffer.from('synthetic media')); responses[index].emit('end'); };
  return { media, source, pending, appended, responses, complete };
}

test('destroying a source clears only its owned buffers and cancels pending attachment polling', async t => {
  const f = fixture(t), a = f.source(), b = f.source(), track = f.media.base.addDownloadTracks([{}]).trackids[0];
  f.media.base.createRequest(1, track, 'https://fixture.invalid/media', 0, -1, 1);
  f.media.base.attachRequestToSourceBuffer(1, a.bid); f.media.base.attachDataToSourceBuffer(Buffer.from('independent'), b.sid, b.bid);
  assert.equal(f.pending.size, 1);
  const owned = f.media.base._buffers.get(a.bid);
  f.media.base.destroyMediaSource(a.sid); assert.equal(f.pending.size, 0); assert.equal(owned.parts.length, 0); assert.equal(f.media.base._buffers.has(a.bid), false);
  assert.equal(f.media.base._buffers.get(b.bid).parts.length, 1);
  assert.equal(f.media.base.attachDataToSourceBuffer(Buffer.from('late'), a.sid, a.bid).success, false);
  assert.equal(f.media.base.createSourceBuffers(a.sid, [1]).success, false);
  await new Promise(resolve => setImmediate(resolve)); f.complete(); await wait(35);
  assert.deepEqual(f.appended, [b.bid]); assert.equal(f.pending.size, 0);
});

test('aborting a request cancels all pending attachments and abort before startup creates no transport', async t => {
  const f = fixture(t), a = f.source(), track = f.media.base.addDownloadTracks([{}]).trackids[0];
  f.media.base.createRequest(1, track, 'https://fixture.invalid/media', 0, -1, 1); f.media.base.attachRequestToSourceBuffer(1, a.bid);
  f.media.base.abortRequest(1); assert.equal(f.pending.size, 0);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(f.responses.length, 0);
  await wait(35); assert.deepEqual(f.appended, []);
  f.media.base.destroyMediaSource(a.sid); assert.equal(f.media.base._requests.has(1), false);
});

test('completed requests remain reusable across sources until explicit track retirement and final detach', async t => {
  const f = fixture(t), a = f.source(), b = f.source(), track = f.media.base.addDownloadTracks([{}]).trackids[0];
  f.media.base.createRequest(1, track, 'https://fixture.invalid/media', 0, -1, 1);
  await new Promise(resolve => setImmediate(resolve)); f.complete();
  f.media.base.attachRequestToSourceBuffer(1, a.bid);
  const request = f.media.base._requests.get(1), payload = request.body;
  f.media.base.destroyMediaSource(a.sid);
  assert.equal(f.media.base._requests.get(1), request); assert.equal(request.body, payload);
  assert.equal(f.media.base.attachRequestToSourceBuffer(1, b.bid).success, true);
  f.media.base.removeDownloadTracks([track]); assert.equal(request.body, payload, 'The surviving source still owns these bytes.');
  f.media.base.destroyMediaSource(b.sid);
  assert.equal(f.media.base._requests.has(1), false); assert.equal(request.body, undefined);
});

test('a shared retired request is retained until all live source references are destroyed', async t => {
  const f = fixture(t), a = f.source(), b = f.source(), track = f.media.base.addDownloadTracks([{}]).trackids[0];
  f.media.base.createRequest(1, track, 'https://fixture.invalid/media', 0, -1, 1);
  await new Promise(resolve => setImmediate(resolve)); f.complete();
  f.media.base.attachRequestToSourceBuffer(1, a.bid); f.media.base.attachRequestToSourceBuffer(1, b.bid);
  const request = f.media.base._requests.get(1); f.media.base.removeDownloadTracks([track]);
  f.media.base.destroyMediaSource(a.sid); assert.ok(request.body); assert.equal(f.media.base._requests.get(1), request);
  f.media.base.destroyMediaSource(b.sid); assert.equal(request.body, undefined); assert.equal(f.media.base._requests.has(1), false);
});

test('pending requests detached from a destroyed source can finish and be reused without stale callbacks', async t => {
  const f = fixture(t), a = f.source(), b = f.source(), track = f.media.base.addDownloadTracks([{}]).trackids[0];
  f.media.base.createRequest(1, track, 'https://fixture.invalid/media', 0, -1, 1); f.media.base.attachRequestToSourceBuffer(1, a.bid); f.media.base.destroyMediaSource(a.sid);
  await new Promise(resolve => setImmediate(resolve)); f.complete();
  assert.equal(f.media.base.attachRequestToSourceBuffer(1, b.bid).success, true); assert.deepEqual(f.appended, [b.bid]);
  await wait(35); assert.deepEqual(f.appended, [b.bid]); assert.equal(f.pending.size, 0);
});
