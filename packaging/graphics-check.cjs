'use strict';
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveDisplayEnvironment } = require('../src/core/display-environment.cjs');

const CODES = new Set(['GRAPHICS_READY', 'SDL_INIT_FAILED', 'WINDOW_CREATE_FAILED', 'GL_CONTEXT_FAILED', 'GL_SHADER_FAILED', 'GL_RENDER_FAILED']);
const BACKENDS = new Set(['x11', 'wayland', 'offscreen', 'kmsdrm', 'dummy', 'cocoa', 'windows', 'unknown']);

function graphicsEnvironment(env, display) {
  const selected = { ...env };
  for (const key of ['SDL_VIDEODRIVER', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'SteamGamepadUI', 'GAMESCOPE_WAYLAND_DISPLAY', 'NETFLIX_FULLSCREEN']) delete selected[key];
  return { ...selected, ...display.env };
}

// This probe opens only a hidden synthetic renderer, without external assets,
// accounts, media or persistent window state. Never return native stderr.
function checkGraphics(root, { env = process.env, displayBackend, run = spawnSync } = {}) {
  let display;
  try { display = resolveDisplayEnvironment({ env, displayBackend }); }
  catch (error) {
    const code = ['DISPLAY_UNAVAILABLE', 'DISPLAY_ENV_INVALID', 'DISPLAY_BACKEND_INVALID'].includes(error.code) ? error.code : 'GRAPHICS_PROBE_FAILED';
    return { schemaVersion: 1, status: 'failed', code, backend: 'unknown' };
  }
  const failure = code => ({ schemaVersion: 1, status: 'failed', code, backend: display.backend || 'unknown' });
  if (!display.backend) return failure('DISPLAY_UNAVAILABLE');
  let result;
  try {
    result = run(path.join(root, 'opt/netflix-tv/native/scene_viewer'), ['--check-graphics'], {
      env: graphicsEnvironment(env, display), encoding: 'utf8', timeout: 8000, maxBuffer: 16384, windowsHide: true
    });
  } catch { return failure('GRAPHICS_PROBE_FAILED'); }
  if (result.error || result.signal) return failure(result.error?.code === 'ETIMEDOUT' ? 'GRAPHICS_TIMEOUT' : 'GRAPHICS_PROBE_FAILED');
  let report;
  try { report = JSON.parse(result.stdout); } catch { return failure('GRAPHICS_PROBE_FAILED'); }
  if (report?.schemaVersion !== 1 || !CODES.has(report.code) || !BACKENDS.has(report.backend)) return failure('GRAPHICS_PROBE_FAILED');
  const ready = report.code === 'GRAPHICS_READY';
  if (report.status !== (ready ? 'ready' : 'failed') || result.status !== (ready ? 0 : 70) || report.backend !== display.backend && report.backend !== 'unknown') return failure('GRAPHICS_PROBE_FAILED');
  return { schemaVersion: 1, status: ready ? 'ready' : 'failed', code: report.code, backend: report.backend };
}

module.exports = { checkGraphics, graphicsEnvironment };
