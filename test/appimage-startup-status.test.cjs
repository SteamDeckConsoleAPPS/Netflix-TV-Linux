'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStartupStatus, normalizeStartupCode } = require('../packaging/startup-status.cjs');
const MANIFEST = { version: '0.1.0-preview.2', channel: 'main', sourceRevision: 'a'.repeat(40) };
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv-startup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, env: {}, manifest: { ...MANIFEST } };
}
function overwrite(report, value) {
  fs.writeFileSync(report.file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  fs.chmodSync(report.file, 0o600);
}

test('startup reports whitelist fields and normalize unknown error codes without storing secrets', t => {
  const options = fixture(t), report = createStartupStatus(options);
  const secret = 'PRIVATE_TOKEN account@example.invalid /home/private https://private.invalid/?key=TOKEN';
  const value = report.write({ status: 'ready', phase: 'host', code: secret, message: secret,
    error: { code: secret }, env: { TOKEN: secret }, path: secret, account: secret,
    backend: secret, signal: secret, exitCode: 9999, version: secret, sourceRevision: secret });
  assert.equal(value.code, 'SETUP_OR_STARTUP_FAILED');
  assert.equal(value.status, 'failed'); assert.equal(value.phase, 'host');
  assert.deepEqual(Object.keys(value).sort(), ['schemaVersion', 'version', 'channel', 'sourceRevision', 'status', 'phase', 'code', 'updatedAt'].sort());
  assert.equal(value.version, MANIFEST.version); assert.equal(value.sourceRevision, MANIFEST.sourceRevision);
  assert.equal(fs.readFileSync(report.file, 'utf8').includes(secret), false);
  assert.deepEqual(report.read(), value);
  for (const code of ['toString', '__proto__', 'constructor', null, { code: 'HOST_FAILED' }]) {
    assert.equal(normalizeStartupCode(code), 'SETUP_OR_STARTUP_FAILED');
  }
});

test('unknown failures preserve a known stage while discarding raw codes and success status', t => {
  const report = createStartupStatus(fixture(t));
  const value = report.write({ code: 'PRIVATE_NETWORK_ERROR', phase: 'setup', status: 'ready' });
  assert.equal(value.phase, 'setup'); assert.equal(value.status, 'failed');
  assert.equal(value.code, 'SETUP_OR_STARTUP_FAILED');
  assert.equal(JSON.stringify(report.read()).includes('PRIVATE_NETWORK_ERROR'), false);
  assert.equal(report.write({ code: 'PRIVATE', phase: 'PRIVATE_PHASE' }).phase, 'startup');
});

test('recognized failure and cancellation codes cannot be mislabeled as ready', t => {
  const report = createStartupStatus(fixture(t));
  const failed = report.write({ code: 'SDL_INIT_FAILED', status: 'ready', phase: 'graphics' });
  assert.equal(failed.status, 'failed'); assert.equal(report.read().status, 'failed');
  assert.equal(report.write({ code: 'SETUP_CANCELLED', status: 'ready' }).status, 'cancelled');
  const original = report.write({ code: 'GL_RENDER_FAILED' });
  overwrite(report, { ...original, status: 'ready' });
  assert.equal(report.read().status, 'failed');
});

test('main and HEVC have independent reports and honor an absolute XDG state root', t => {
  const options = fixture(t);
  const main = createStartupStatus(options);
  const hevc = createStartupStatus({ ...options, manifest: { ...MANIFEST, channel: 'hevc' } });
  assert.equal(main.read(), null); assert.equal(hevc.read(), null);
  main.write({ code: 'STARTING' }); hevc.write({ code: 'SETUP_CANCELLED' });
  assert.equal(main.file, path.join(options.home, '.local/state/netflix-tv-appimage/startup-main.json'));
  assert.equal(hevc.read().status, 'cancelled'); assert.equal(main.read().status, 'starting');
  const selected = createStartupStatus({ ...options, env: { XDG_STATE_HOME: path.join(options.home, 'custom-state'), TOKEN: 'private' } });
  assert.equal(selected.file, path.join(options.home, 'custom-state/netflix-tv-appimage/startup-main.json'));
  assert.throws(() => createStartupStatus({ ...options, env: { XDG_STATE_HOME: '../outside' } }), { code: 'STARTUP_STATUS_DIRECTORY_INVALID' });
});

test('atomic replacement keeps old readers intact and creates only private complete files', t => {
  const report = createStartupStatus(fixture(t));
  const first = report.write({ code: 'STARTING' });
  const fd = fs.openSync(report.file, 'r');
  t.after(() => fs.closeSync(fd));
  const rename = fs.renameSync;
  let observed = false;
  const hook = t.mock.method(fs, 'renameSync', function (source, target) {
    assert.equal(target, report.file);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), first);
    const pending = JSON.parse(fs.readFileSync(source, 'utf8'));
    assert.equal(pending.code, 'GRAPHICS_READY');
    assert.equal(fs.lstatSync(source).mode & 0o7777, 0o600);
    assert.equal(path.dirname(source), path.dirname(target));
    observed = true;
    return rename(source, target);
  });
  const second = report.write({ code: 'GRAPHICS_READY', backend: 'x11' });
  hook.mock.restore();
  assert.equal(observed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(fd, 'utf8')), first);
  assert.deepEqual(report.read(), second);
  assert.equal(fs.lstatSync(path.dirname(report.file)).mode & 0o7777, 0o700);
  const stat = fs.lstatSync(report.file);
  assert.equal(stat.mode & 0o7777, 0o600); assert.equal(stat.nlink, 1);
  if (process.getuid) assert.equal(stat.uid, process.getuid());
  assert.deepEqual(fs.readdirSync(path.dirname(report.file)), ['startup-main.json']);
});

test('failed atomic replacement leaves the old report and removes its temporary file', t => {
  const report = createStartupStatus(fixture(t));
  const first = report.write({ code: 'TOOLS_READY' });
  const hook = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('private underlying failure'), { code: 'EIO' }); });
  assert.throws(() => report.write({ code: 'HOST_FAILED' }), { code: 'EIO' });
  hook.mock.restore();
  assert.deepEqual(report.read(), first);
  assert.deepEqual(fs.readdirSync(path.dirname(report.file)), ['startup-main.json']);
});

test('existing reports are sanitized again and preserve their own valid revision and time', t => {
  const report = createStartupStatus(fixture(t));
  const value = report.write({ code: 'HOST_EXITED', exitCode: 0, signal: 'SIGTERM', backend: 'wayland' });
  overwrite(report, { ...value, version: '0.0.1', sourceRevision: 'b'.repeat(40), error: 'PRIVATE_TOKEN', message: 'PRIVATE_TOKEN', env: { TOKEN: 'PRIVATE_TOKEN' }, extra: 'PRIVATE_TOKEN' });
  const read = report.read();
  assert.equal(read.version, '0.0.1'); assert.equal(read.sourceRevision, 'b'.repeat(40));
  assert.equal(read.updatedAt, value.updatedAt); assert.equal(read.exitCode, 0);
  assert.equal(JSON.stringify(read).includes('PRIVATE_TOKEN'), false);
  assert.equal(read.signal, 'SIGTERM'); assert.equal(read.backend, 'wayland');
  overwrite(report, { ...value, code: 'PRIVATE_TOKEN', status: 'ready', phase: 'host', backend: 'PRIVATE_TOKEN', signal: 'PRIVATE_TOKEN' });
  assert.equal(report.read().code, 'SETUP_OR_STARTUP_FAILED');
  assert.equal(report.read().status, 'failed'); assert.equal(report.read().phase, 'host');
  assert.equal('backend' in report.read(), false); assert.equal('signal' in report.read(), false);
});

test('malformed, oversized and invalid-schema reports return null without a large read', t => {
  const report = createStartupStatus(fixture(t));
  const value = report.write({ code: 'STARTING' });
  for (const invalid of ['{broken', 'null', '[]', { ...value, schemaVersion: 2 },
    { ...value, version: null }, { ...value, channel: 'hevc' },
    { ...value, sourceRevision: 'not-a-revision' }, { ...value, updatedAt: '2026-99-99T00:00:00.000Z' }]) {
    overwrite(report, invalid); assert.equal(report.read(), null);
  }
  overwrite(report, 'x'.repeat(8193));
  let read = false;
  const original = fs.readSync;
  const hook = t.mock.method(fs, 'readSync', (...args) => { read = true; return original(...args); });
  assert.equal(report.read(), null); assert.equal(read, false);
  hook.mock.restore();
});

test('only bounded exit codes and known signals/backends are retained', t => {
  const report = createStartupStatus(fixture(t));
  const known = report.write({ code: 'HOST_FAILED', status: 'failed', phase: 'host', exitCode: 255, signal: 'SIGSEGV', backend: 'kmsdrm' });
  assert.equal(known.exitCode, 255); assert.equal(known.signal, 'SIGSEGV'); assert.equal(known.backend, 'kmsdrm');
  for (const exitCode of [-1, 256, 1.5, Infinity, NaN, '70']) {
    assert.equal('exitCode' in report.write({ code: 'HOST_FAILED', exitCode }), false);
  }
  for (const code of ['TOOLS_READY', 'CHECK_FAILED', 'SDL_INIT_FAILED', 'WINDOW_CREATE_FAILED', 'GL_CONTEXT_FAILED', 'GL_SHADER_FAILED', 'GL_RENDER_FAILED', 'GRAPHICS_TIMEOUT', 'GRAPHICS_PROBE_FAILED', 'DISPLAY_UNAVAILABLE', 'DISPLAY_ENV_INVALID', 'DISPLAY_BACKEND_INVALID', 'SETUP_CANCELLED', 'SETUP_DIALOG_FAILED', 'SETUP_READY', 'HOST_EXITED', 'HOST_FAILED']) {
    assert.equal(normalizeStartupCode(code), code);
    assert.equal(report.write({ code }).code, code);
  }
});

test('report symlinks and hardlinks are rejected without modifying their targets', t => {
  const options = fixture(t), report = createStartupStatus(options);
  const outside = path.join(options.home, 'outside'); fs.writeFileSync(outside, 'private outside bytes', { mode: 0o600 });
  fs.symlinkSync(outside, report.file);
  assert.throws(() => report.write({ code: 'STARTING' }), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
  assert.throws(() => report.read(), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
  assert.throws(() => createStartupStatus(options), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'private outside bytes');
  fs.unlinkSync(report.file); fs.linkSync(outside, report.file);
  assert.throws(() => report.write({ code: 'STARTING' }), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
  assert.throws(() => report.read(), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'private outside bytes');
});

test('symlinked state directories and ancestors are rejected before writes or chmod', t => {
  const options = fixture(t), outside = path.join(options.home, 'outside'); fs.mkdirSync(outside, { mode: 0o755 });
  const state = path.join(options.home, '.local/state'); fs.mkdirSync(state, { recursive: true });
  fs.symlinkSync(outside, path.join(state, 'netflix-tv-appimage'));
  assert.throws(() => createStartupStatus(options), { code: 'STARTUP_STATUS_UNSAFE_DIRECTORY' });
  assert.equal(fs.statSync(outside).mode & 0o777, 0o755); assert.deepEqual(fs.readdirSync(outside), []);
  const another = fixture(t); fs.symlinkSync(outside, path.join(another.home, '.local'));
  assert.throws(() => createStartupStatus(another), { code: 'STARTUP_STATUS_UNSAFE_DIRECTORY' });
});

test('unsafe permissions and foreign ownership are rejected on every access', t => {
  const report = createStartupStatus(fixture(t)); report.write({ code: 'STARTING' });
  fs.chmodSync(report.file, 0o644);
  assert.throws(() => report.read(), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
  assert.throws(() => report.write({ code: 'HOST_EXITED' }), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
  fs.chmodSync(report.file, 0o600);
  if (process.getuid) {
    const original = fs.lstatSync;
    const hook = t.mock.method(fs, 'lstatSync', (...args) => {
      const stat = original(...args);
      return args[0] === report.file ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: process.getuid() + 1 }) : stat;
    });
    assert.throws(() => report.read(), { code: 'STARTUP_STATUS_UNSAFE_FILE' });
    hook.mock.restore();
  }
  fs.chmodSync(path.dirname(report.file), 0o755);
  assert.throws(() => report.write({ code: 'HOST_EXITED' }), { code: 'STARTUP_STATUS_UNSAFE_DIRECTORY' });
});

test('invalid package identity fails before creating a status directory', t => {
  const options = fixture(t);
  for (const manifest of [null, {}, { ...MANIFEST, version: undefined }, { ...MANIFEST, version: '../private' },
    { ...MANIFEST, version: 'v'.repeat(81) }, { ...MANIFEST, sourceRevision: 'a'.repeat(41) },
    { ...MANIFEST, channel: '../main' }]) {
    assert.throws(() => createStartupStatus({ ...options, manifest }), { code: 'STARTUP_STATUS_MANIFEST_INVALID' });
  }
  assert.deepEqual(fs.readdirSync(options.home), []);
});
