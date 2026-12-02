'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { VerifiedBundle } = require('../src/core/bundle.cjs');
const { validateConfig } = require('../src/core/config.cjs');
const { appPaths, ensurePrivateDirectory } = require('../src/core/paths.cjs');
const { SessionStore } = require('../src/core/session.cjs');
const { Scene, Widget } = require('../src/core/scene.cjs');
const { Input } = require('../src/core/input.cjs');
const { Lifecycle } = require('../src/core/lifecycle.cjs');
const { Network, allowedHostname } = require('../src/core/network.cjs');
const { createNetworkBridge } = require('../src/core/network-bridge.cjs');
const { TvRuntime } = require('../src/core/runtime.cjs');
const { parseArgs } = require('../src/app/main.cjs');
function fixture(t, code = 'globalThis.result=41+1;') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-core-test-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'entry.js'); fs.writeFileSync(file, code, { mode: 0o600 });
  const manifest = { schema: 'netflix-tv-bundle-v1', id: 'fixture-1', baseUrl: 'https://assets.nflxext.com/us/tvui/ql/fixture/release/', entry: 'entry.js', files: [{ path: 'entry.js', sha256: crypto.createHash('sha256').update(code).digest('hex') }] };
  const manifestFile = path.join(root, 'bundle.json'); fs.writeFileSync(manifestFile, JSON.stringify(manifest), { mode: 0o600 });
  return { root, file, manifest, manifestFile };
}
test('bundle is verified before execution and cached bytes cannot be replaced afterward', t => {
  const f = fixture(t); const bundle = new VerifiedBundle(f.manifestFile);
  fs.writeFileSync(f.file, 'throw Error("changed")');
  assert.equal(bundle.resolve('entry.js').code, 'globalThis.result=41+1;');
  assert.throws(() => bundle.resolve('https://elsewhere.test/entry.js'), { code: 'SCRIPT_NOT_VERIFIED' });
  assert.throws(() => new VerifiedBundle(f.manifestFile), { code: 'BUNDLE_INTEGRITY' });
});
test('bundle rejects symlinks, writable files and cross-generation requests', t => {
  const f = fixture(t); fs.renameSync(f.file, f.file + '.real'); fs.symlinkSync(f.file + '.real', f.file);
  assert.throws(() => new VerifiedBundle(f.manifestFile), { code: 'UNSAFE_BUNDLE_FILE' });
  fs.unlinkSync(f.file); fs.renameSync(f.file + '.real', f.file); fs.chmodSync(f.file, 0o666);
  assert.throws(() => new VerifiedBundle(f.manifestFile), { code: 'UNSAFE_BUNDLE_FILE' });
  fs.chmodSync(f.file, 0o600); const bundle = new VerifiedBundle(f.manifestFile);
  assert.throws(() => bundle.resolve('../other/release/entry.js'), { code: 'SCRIPT_NOT_VERIFIED' });
});
test('configuration rejects unknown options and unsafe profile names', () => {
  assert.equal(validateConfig({ seconds: 5 }).seconds, 5);
  assert.throws(() => validateConfig({ profile: '../other' }), { code: 'INVALID_CONFIG' });
  assert.throws(() => validateConfig({ disableTls: true }), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseArgs(['--seconds', 'NaN']), { code: 'INVALID_CONFIG' });
  assert.equal(parseArgs(['--check']).check, true);
});
test('XDG locations and private session state remain separate from application files', t => {
  const f = fixture(t); const paths = appPaths({ HOME: f.root, XDG_DATA_HOME: path.join(f.root, 'data') });
  assert.equal(paths.data, path.join(f.root, 'data/netflix-tv'));
  const store = new SessionStore(paths.data); store.write({ profile: 'fixture' }); assert.deepEqual(store.read(), { profile: 'fixture' });
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  fs.chmodSync(store.file, 0o644); assert.throws(() => store.read(), { code: 'UNSAFE_SESSION' });
});
test('scene tree rejects cycles and never claims unattached rendering works', () => {
  const scene = new Scene(); const root = new Widget(), child = new Widget(); root.appendChild(child);
  assert.throws(() => child.appendChild(root), { code: 'INVALID_WIDGET' });
  assert.throws(() => scene.update(), { code: 'NATIVE_RENDERER_REQUIRED' });
  scene.attach({ render: () => 'frame' }); assert.equal(scene.update(), 'frame');
});
test('input validation emits actual key transitions only', () => {
  const input = new Input(); const events = []; input.on('key', e => events.push(e));
  assert.equal(input.dispatch('right', true), true); input.dispatch('right', false);
  assert.deepEqual(events.map(x => [x.data.code, x.data.type]), [[39, 'press'], [39, 'release']]);
  assert.equal(input.dispatch('unknown', true), false); assert.equal(input.text(0xd800), false);
});
test('lifecycle closes timers and cleanup exactly once', async () => {
  const life = new Lifecycle(); let called = 0, closed = 0; life.timeout(() => called++, 20); life.onClose(() => closed++); life.close(); life.close();
  await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(called, 0); assert.equal(closed, 1); assert.equal(life.timers.size, 0);
});
test('network policy rejects insecure, nonservice and credential-bearing URLs before I/O', () => {
  const network = new Network();
  for (const url of ['http://netflix.com/', 'https://netflix.com.attacker.test/', 'https://user:pass@netflix.com/', 'https://netflix.com:8443/']) assert.throws(() => network.request({ url }), { code: 'NETWORK_POLICY' });
  assert.equal(allowedHostname('api-global.netflix.com'), true); network.close();
});
test('cancelled callback bridge does not deliver a late response', async () => {
  let settle; const network = { request: () => new Promise(resolve => { settle = resolve; }), close() {} };
  const life = new Lifecycle(); const bridge = createNetworkBridge(network, life.timeout.bind(life)); let delivered = 0;
  const action = bridge.get({ url: 'https://www.netflix.com/' }, () => delivered++); action.cancel(); settle({ statusCode: 200, headers: {}, body: Buffer.from('ok') });
  await new Promise(resolve => setTimeout(resolve, 15)); assert.equal(delivered, 0); life.close(); bridge.close();
});
test('actual verified fixture entry executes and missing native contracts are reported honestly', t => {
  const f = fixture(t, 'globalThis.result=nrdp.mono(); void nrdp.notImplemented;');
  const bundle = new VerifiedBundle(f.manifestFile); const runtime = new TvRuntime(bundle, { network: { close() {} } });
  runtime.evaluate(); assert.deepEqual(runtime.loaded, ['entry.js']); assert.deepEqual(runtime.summary().unsupportedContracts, ['nrdp.notImplemented']);
  assert.equal(runtime.summary().protectedPlaybackObserved, false); runtime.close(); assert.equal(runtime.lifecycle.timers.size, 0);
});
test('native scene protocol preserves actual hierarchy and rejects cycles', () => {
  const { serializeScene } = require('../src/core/native-renderer.cjs');
  const root = new Widget({ width: 1280, height: 720, color: 0xff0000ff });
  const child = new Widget({ x: 10, y: 20, width: 40, height: 50, color: 0xffffffff }); root.appendChild(child);
  assert.match(serializeScene(root), /^VIEW 1280 720\nSPLASH 1 1\nW 0 0 0 1280 720 ff0000ff 1 1\nW 1 10 20 40 50 ffffffff 1 1\n$/);
  child.children.push(root); assert.throws(() => serializeScene(root), { code: 'SCENE_LIMIT' });
});
