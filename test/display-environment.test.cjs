'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveDisplayEnvironment } = require('../src/core/display-environment.cjs');
function runtime(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-display-test-'));
  fs.chmodSync(directory, 0o700); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('Desktop with only Wayland selects its actual session without forcing fullscreen', t => {
  const directory = runtime(t);
  const selected = resolveDisplayEnvironment({ env: { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: directory, XDG_CURRENT_DESKTOP: 'KDE', NETFLIX_FULLSCREEN: '1', LD_PRELOAD: '/untrusted.so' } });
  assert.equal(selected.backend, 'wayland'); assert.equal(selected.gamingMode, false);
  assert.deepEqual(selected.env, { SDL_VIDEODRIVER: 'wayland', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: directory });
});

test('automatic selection preserves X11 preference when both displays exist', t => {
  const directory = runtime(t);
  const selected = resolveDisplayEnvironment({ env: { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: directory, XAUTHORITY: path.join(directory, 'authority') } });
  assert.equal(selected.backend, 'x11'); assert.equal(selected.env.DISPLAY, ':1'); assert.equal(selected.env.XAUTHORITY, path.join(directory, 'authority'));
  assert.equal('NETFLIX_FULLSCREEN' in selected.env, false);
});

test('Gaming Mode retains explicit X11 and passes only positive bounded fullscreen markers', t => {
  const directory = runtime(t);
  const selected = resolveDisplayEnvironment({ displayBackend: 'x11', env: { DISPLAY: ':2', WAYLAND_DISPLAY: 'gamescope-0', XDG_RUNTIME_DIR: directory, GAMESCOPE_WAYLAND_DISPLAY: 'gamescope-0', SteamGamepadUI: '0' } });
  assert.equal(selected.backend, 'x11'); assert.equal(selected.gamingMode, true);
  assert.equal(selected.env.SDL_VIDEODRIVER, 'x11'); assert.equal(selected.env.SteamGamepadUI, '1'); assert.equal(selected.env.NETFLIX_FULLSCREEN, '1');
  assert.equal('GAMESCOPE_WAYLAND_DISPLAY' in selected.env, false);
});

test('Gamescope Xwayland works without native Wayland exposure or a runtime directory', () => {
  const selected = resolveDisplayEnvironment({ env: { DISPLAY: ':0', GAMESCOPE_WAYLAND_DISPLAY: 'gamescope-0' } });
  assert.equal(selected.backend, 'x11'); assert.equal(selected.gamingMode, true); assert.equal(selected.env.NETFLIX_FULLSCREEN, '1');
  assert.equal('WAYLAND_DISPLAY' in selected.env, false);
});

test('explicit Wayland overrides X11 when the selected Wayland session is valid', t => {
  const directory = runtime(t), socket = path.join(directory, 'wayland-0');
  const selected = resolveDisplayEnvironment({ displayBackend: 'wayland', env: { DISPLAY: ':1', WAYLAND_DISPLAY: socket, XDG_RUNTIME_DIR: directory } });
  assert.equal(selected.backend, 'wayland'); assert.equal(selected.env.WAYLAND_DISPLAY, socket);
});

test('absent displays have an explicit unavailable result and headless preserves no display environment', () => {
  assert.deepEqual(resolveDisplayEnvironment({ env: {} }), { backend: null, gamingMode: false, env: {} });
  const selected = resolveDisplayEnvironment({ headless: true, displayBackend: 'wayland', env: { SteamGamepadUI: '1' } });
  assert.deepEqual(selected, { backend: 'wayland', gamingMode: true, env: {} });
  assert.throws(() => resolveDisplayEnvironment({ displayBackend: 'x11', env: {} }), { code: 'DISPLAY_UNAVAILABLE' });
  assert.throws(() => resolveDisplayEnvironment({ displayBackend: 'wayland', env: { DISPLAY: ':0' } }), { code: 'DISPLAY_UNAVAILABLE' });
});

test('invalid backend, display names, paths and non-string values fail without command expansion', t => {
  const directory = runtime(t);
  for (const displayBackend of ['x11; touch /tmp/no', 'offscreen', '', null]) assert.throws(() => resolveDisplayEnvironment({ displayBackend, env: {} }), { code: 'DISPLAY_BACKEND_INVALID' });
  for (const DISPLAY of [':0\n', '$(command)', 1, 'host name:0']) assert.throws(() => resolveDisplayEnvironment({ env: { DISPLAY } }), { code: 'DISPLAY_ENV_INVALID' });
  for (const WAYLAND_DISPLAY of ['../other', '/tmp/other', 'wayland-0\0']) assert.throws(() => resolveDisplayEnvironment({ env: { WAYLAND_DISPLAY, XDG_RUNTIME_DIR: directory } }), { code: 'DISPLAY_ENV_INVALID' });
  assert.throws(() => resolveDisplayEnvironment({ env: { DISPLAY: ':0', XAUTHORITY: '../authority' } }), { code: 'DISPLAY_ENV_INVALID' });
  assert.throws(() => resolveDisplayEnvironment({ env: null }), { code: 'DISPLAY_ENV_INVALID' });
});

test('Wayland runtime must exist, be an owned directory, and have private permissions', t => {
  const directory = runtime(t), publicDir = path.join(directory, 'public'), link = path.join(directory, 'link');
  fs.mkdirSync(publicDir, { mode: 0o755 }); fs.chmodSync(publicDir, 0o755); fs.symlinkSync(directory, link);
  for (const XDG_RUNTIME_DIR of ['relative', path.join(directory, 'missing'), publicDir, link]) {
    assert.throws(() => resolveDisplayEnvironment({ env: { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR } }), { code: 'DISPLAY_ENV_INVALID' });
  }
});

test('false and malformed Gamescope markers are not forwarded and Desktop remains windowed', () => {
  for (const env of [{ SteamGamepadUI: '0' }, { SteamGamepadUI: 'false' }, { GAMESCOPE_WAYLAND_DISPLAY: '../bad' }, { GAMESCOPE_WAYLAND_DISPLAY: '$(command)' }]) {
    const selected = resolveDisplayEnvironment({ env: { DISPLAY: 'localhost:10.0', ...env } });
    assert.equal(selected.gamingMode, false); assert.deepEqual(selected.env, { SDL_VIDEODRIVER: 'x11', DISPLAY: 'localhost:10.0' });
  }
});
