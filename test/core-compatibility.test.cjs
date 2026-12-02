'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareCompatibility } = require('../src/core/compatibility-launch.cjs');
const { parseArgs } = require('../src/app/main.cjs');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-compat-test-'));
  const old = Object.fromEntries(['XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME'].map(k => [k, process.env[k]]));
  for (const key of Object.keys(old)) process.env[key] = path.join(root, key.toLowerCase());
  t.after(() => { for (const [key, value] of Object.entries(old)) value === undefined ? delete process.env[key] : process.env[key] = value; fs.rmSync(root, { force: true, recursive: true }); });
  const assets = path.join(root, 'assets'), native = path.join(root, 'native');
  for (const relative of ['tvui/apps/gibbontvui/20261016_37301/release','boot','fonts']) fs.mkdirSync(path.join(assets, relative), { recursive: true });
  fs.writeFileSync(path.join(assets, 'tvui/apps/gibbontvui/20261016_37301/release/darwinBootstrap.js'), 'void 0;');
  for (const name of ['upgrade_policy.json','nonmember_policy.txt']) fs.writeFileSync(path.join(assets, 'boot', name), '{}');
  fs.mkdirSync(native); for (const name of ['cdmhost','scene_viewer']) fs.writeFileSync(path.join(native, name), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  return { root, assets, native };
}
test('normal launch selects TV engine and diagnostic is opt-in', () => {
  assert.equal(parseArgs([]).backend, 'tv'); assert.equal(parseArgs([]).seconds, 0);
  assert.equal(parseArgs(['--diagnostic']).backend, 'diagnostic');
  assert.equal(parseArgs(['--diagnostic']).seconds, 25);
});
test('compatibility plan uses isolated profile, native helpers and runtime paths', t => {
  const f = fixture(t); const plan = prepareCompatibility({ assetsDir: f.assets, nativeDir: f.native, profile: 'fixture', seconds: 15, testInput: '1000:right' });
  assert.match(plan.args[0], /src\/runtime\/host\.cjs$/);
  assert.equal(plan.env.NETFLIX_TV_NATIVE_DIR, f.native); assert.equal(plan.env.NETFLIX_TV_ASSETS_DIR, f.assets);
  assert.equal(plan.env.NETFLIX_TV_CACHE_DIR, plan.runtimeDirectory);
  t.after(() => fs.rmSync(plan.env.NETFLIX_TV_FRAME_DIR, { recursive: true, force: true }));
  assert.equal(fs.statSync(plan.env.NETFLIX_TV_FRAME_DIR).mode & 0o777, 0o700);
  assert.equal(plan.env.CDM_SOCK, path.join(plan.runtimeDirectory, 'cdm.sock'));
  assert.equal(plan.env.PROFEXIT, '15000'); assert.equal(plan.env.INJECT, '1000:right');
  assert.equal(plan.env.NOCDMHOST, '1'); assert.equal(plan.env.NODE_TLS_REJECT_UNAUTHORIZED, '1');
  assert.equal(plan.env.CDM_OPS, 'none'); assert.equal(plan.env.NODESKTOPENTRY, '1');
  assert.equal(plan.env.NETFLIX_TV_UI_MODE, 'service');
  assert.equal('NETLOG' in plan.env, false); assert.equal('LICDBG' in plan.env, false);
});
test('selected UI preference is passed explicitly without inheriting arbitrary environment flags', t => {
  const f = fixture(t); const plan = prepareCompatibility({ assetsDir: f.assets, nativeDir: f.native, uiMode: 'modern' });
  t.after(() => fs.rmSync(plan.env.NETFLIX_TV_FRAME_DIR, { recursive: true, force: true }));
  assert.equal(plan.env.NETFLIX_TV_UI_MODE, 'modern');
  assert.throws(() => prepareCompatibility({ assetsDir: f.assets, nativeDir: f.native, uiMode: 'unknown' }), { code: 'INVALID_CONFIG' });
});
test('interactive TV launch does not autoexit and never imports account state', t => {
  const f = fixture(t); const plan = prepareCompatibility({ assetsDir: f.assets, nativeDir: f.native, profile: 'fresh', seconds: 0 });
  t.after(() => fs.rmSync(plan.env.NETFLIX_TV_FRAME_DIR, { recursive: true, force: true }));
  assert.equal('PROFEXIT' in plan.env, false); assert.equal(fs.existsSync(plan.env.JAR_FILE), false);
  assert.equal(fs.statSync(plan.runtimeDirectory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(plan.dataDirectory).mode & 0o777, 0o700);
});

test('I420 launch rejects old viewers and accepts only a matching native frame protocol', t => {
  const f = fixture(t);
  assert.throws(() => prepareCompatibility({ assetsDir: f.assets, nativeDir: f.native, frameFormat: 'i420' }), { code: 'FRAME_FORMAT_UNSUPPORTED' });
  const viewer = path.join(f.native, 'scene_viewer');
  fs.writeFileSync(viewer, '#!/bin/sh\nprintf \'%s\\n\' \'{"frameProtocol":"NTV1","frameFormats":["rgba","i420"]}\'\n', { mode: 0o700 });
  const plan = prepareCompatibility({ assetsDir: f.assets, nativeDir: f.native, frameFormat: 'i420', videoDecoder: 'nvdec' });
  t.after(() => fs.rmSync(plan.env.NETFLIX_TV_FRAME_DIR, { recursive: true, force: true }));
  assert.equal(plan.env.NETFLIX_TV_FRAME_FORMAT, 'i420');
  assert.equal(plan.env.NETFLIX_TV_VIDEO_DECODER, 'nvdec');
  assert.equal(plan.env.CDM_OPS, 'none');
  assert.equal(plan.env.NODE_TLS_REJECT_UNAUTHORIZED, '1');
});

test('decoder options are explicit and cannot inject arbitrary commands or native flags', () => {
  const args = parseArgs(['--video-decoder', 'nvdec', '--frame-format', 'i420']);
  assert.equal(args.videoDecoder, 'nvdec'); assert.equal(args.frameFormat, 'i420');
  assert.throws(() => parseArgs(['--video-decoder', 'nvdec; command']), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseArgs(['--frame-format', 'hardware-secure']), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseArgs(['--video-codecs', 'h264-hevc']), { code: 'INVALID_CONFIG' });
  assert.equal(parseArgs(['--video-codecs', 'h264-hevc', '--video-decoder', 'nvdec']).videoCodecs, 'h264-hevc');
});
