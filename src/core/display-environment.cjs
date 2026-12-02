'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./errors.cjs');

const DISPLAY_NAME = /^(?:(?:[A-Za-z0-9._-]+(?:\/unix)?|unix\/|\[[0-9A-Fa-f:]+\]))?:\d{1,5}(?:\.\d{1,5})?$/;
const SOCKET_NAME = /^[A-Za-z0-9_.-]{1,255}$/;
function value(env, name) {
  const found = env[name];
  if (found === undefined || found === '') return null;
  if (typeof found !== 'string' || found.length > 4096 || /[\x00-\x1f\x7f]/.test(found)) fail('DISPLAY_ENV_INVALID', 'A display environment value is invalid.');
  return found;
}
function absolutePath(name) {
  return path.isAbsolute(name) && !name.includes('\\') && name.split('/').every(part => part !== '.' && part !== '..');
}
function socketName(name, runtime) {
  if (SOCKET_NAME.test(name) && name !== '.' && name !== '..') return true;
  // libwayland also accepts absolute socket paths. Keep them within the owned
  // session runtime directory rather than forwarding arbitrary filesystem paths.
  return Boolean(runtime && absolutePath(name) && path.dirname(name) === runtime && SOCKET_NAME.test(path.basename(name)));
}
function runtimeDirectory(name) {
  if (!name || !absolutePath(name)) return null;
  try {
    const stat = fs.lstatSync(name);
    if (!stat.isDirectory() || stat.isSymbolicLink() || process.getuid && stat.uid !== process.getuid() || (stat.mode & 0o077)) return null;
    return name;
  } catch { return null; }
}

// Select a client backend, not a compositor. In Gamescope, DISPLAY commonly
// addresses Xwayland while native WAYLAND_DISPLAY is optional. This function
// performs no display connection, changes no desktop settings and forwards no
// loader, command, credential or arbitrary desktop environment variables.
function resolveDisplayEnvironment({ env = process.env, displayBackend, headless = false } = {}) {
  if (!env || typeof env !== 'object' || Array.isArray(env) || typeof headless !== 'boolean') fail('DISPLAY_ENV_INVALID', 'Display settings must be an environment object and a boolean headless option.');
  if (displayBackend !== undefined && !['x11', 'wayland'].includes(displayBackend)) fail('DISPLAY_BACKEND_INVALID', 'The display backend must be x11 or wayland.');
  const display = value(env, 'DISPLAY'), wayland = value(env, 'WAYLAND_DISPLAY'), runtimeValue = value(env, 'XDG_RUNTIME_DIR');
  const runtime = runtimeDirectory(runtimeValue);
  if (display && !DISPLAY_NAME.test(display)) fail('DISPLAY_ENV_INVALID', 'The X11 display name is invalid.');
  const waylandValid = Boolean(wayland && runtime && socketName(wayland, runtime));
  const backend = displayBackend || (display ? 'x11' : waylandValid ? 'wayland' : null);
  if (!headless && displayBackend === 'x11' && !display) fail('DISPLAY_UNAVAILABLE', 'The selected X11 backend has no DISPLAY. Launch from a graphical session or select an available backend.');
  if (!headless && displayBackend === 'wayland' && !waylandValid) fail('DISPLAY_UNAVAILABLE', 'The selected Wayland backend needs a valid WAYLAND_DISPLAY and an owned private XDG_RUNTIME_DIR.');
  if (!headless && !displayBackend && wayland && !waylandValid) fail('DISPLAY_ENV_INVALID', 'Wayland needs an owned private runtime directory and a valid socket name.');
  const gamepad = value(env, 'SteamGamepadUI'), gamescope = value(env, 'GAMESCOPE_WAYLAND_DISPLAY');
  const gamingMode = gamepad === '1' || Boolean(gamescope && socketName(gamescope, runtime));
  if (headless) return { backend, gamingMode, env: {} };
  const forwarded = {};
  if (backend) forwarded.SDL_VIDEODRIVER = backend;
  if (display) forwarded.DISPLAY = display;
  if (waylandValid) forwarded.WAYLAND_DISPLAY = wayland;
  if (runtime) forwarded.XDG_RUNTIME_DIR = runtime;
  const authority = value(env, 'XAUTHORITY');
  if (authority) {
    if (!absolutePath(authority)) fail('DISPLAY_ENV_INVALID', 'XAUTHORITY must be an absolute path.');
    forwarded.XAUTHORITY = authority;
  }
  if (gamingMode && backend) {
    // g_gs() reads presence rather than a boolean. Export only a normalized
    // positive marker, never SteamGamepadUI="0" or unvalidated input.
    forwarded.SteamGamepadUI = '1';
    forwarded.NETFLIX_FULLSCREEN = '1';
  }
  return { backend, gamingMode, env: forwarded };
}

module.exports = { resolveDisplayEnvironment };
