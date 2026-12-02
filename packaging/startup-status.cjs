'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_REPORT_BYTES = 8192;
const VERSION = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/;
const REVISION = /^[a-f0-9]{40}$/;
const PHASES = new Set(['startup', 'tools', 'graphics', 'setup', 'host']);
const BACKENDS = new Set(['x11', 'wayland', 'offscreen', 'kmsdrm', 'dummy', 'cocoa', 'windows', 'unknown']);
const SIGNALS = new Set(['SIGABRT', 'SIGALRM', 'SIGBUS', 'SIGFPE', 'SIGHUP', 'SIGILL', 'SIGINT', 'SIGKILL', 'SIGPIPE', 'SIGQUIT', 'SIGSEGV', 'SIGSYS', 'SIGTERM', 'SIGTRAP', 'SIGUSR1', 'SIGUSR2', 'SIGXCPU', 'SIGXFSZ']);
const DEFAULTS = Object.freeze({
  STARTING: ['startup', 'starting'],
  TOOLS_READY: ['tools', 'ready'],
  CHECK_FAILED: ['tools', 'failed'],
  GRAPHICS_READY: ['graphics', 'ready'],
  SDL_INIT_FAILED: ['graphics', 'failed'],
  WINDOW_CREATE_FAILED: ['graphics', 'failed'],
  GL_CONTEXT_FAILED: ['graphics', 'failed'],
  GL_SHADER_FAILED: ['graphics', 'failed'],
  GL_RENDER_FAILED: ['graphics', 'failed'],
  GRAPHICS_TIMEOUT: ['graphics', 'failed'],
  GRAPHICS_PROBE_FAILED: ['graphics', 'failed'],
  DISPLAY_UNAVAILABLE: ['graphics', 'failed'],
  DISPLAY_ENV_INVALID: ['graphics', 'failed'],
  DISPLAY_BACKEND_INVALID: ['graphics', 'failed'],
  SETUP_CANCELLED: ['setup', 'cancelled'],
  SETUP_DIALOG_FAILED: ['setup', 'failed'],
  SETUP_READY: ['setup', 'ready'],
  HOST_EXITED: ['host', 'stopped'],
  HOST_FAILED: ['host', 'failed'],
  SETUP_OR_STARTUP_FAILED: ['startup', 'failed']
});

function normalizeStartupCode(code) {
  return typeof code === 'string' && Object.hasOwn(DEFAULTS, code) ? code : 'SETUP_OR_STARTUP_FAILED';
}
function fail(code) {
  throw Object.assign(new Error('Startup status storage is unavailable.'), { code });
}
function own(stat) {
  return !process.getuid || stat.uid === process.getuid();
}
function validManifest(manifest) {
  return manifest && typeof manifest.version === 'string' && VERSION.test(manifest.version) && typeof manifest.sourceRevision === 'string' && REVISION.test(manifest.sourceRevision) && ['main', 'hevc'].includes(manifest.channel);
}
function safeDirectory(directory, create) {
  // Check every existing component before recursive mkdir can follow it.
  const parsed = path.parse(directory);
  let current = parsed.root;
  for (const component of directory.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    try {
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) fail('STARTUP_STATUS_UNSAFE_DIRECTORY');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!create) return false;
      try { fs.mkdirSync(current, { mode: 0o700 }); }
      catch (mkdirError) { if (mkdirError.code !== 'EEXIST') throw mkdirError; }
      const created = fs.lstatSync(current);
      if (!created.isDirectory() || created.isSymbolicLink()) fail('STARTUP_STATUS_UNSAFE_DIRECTORY');
    }
  }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !own(stat)) fail('STARTUP_STATUS_UNSAFE_DIRECTORY');
  return true;
}
function assertPrivateDirectory(directory) {
  if (!safeDirectory(directory, false)) fail('STARTUP_STATUS_UNSAFE_DIRECTORY');
  const stat = fs.lstatSync(directory);
  if ((stat.mode & 0o7777) !== 0o700) fail('STARTUP_STATUS_UNSAFE_DIRECTORY');
}
function safeFile(stat) {
  return stat.isFile() && !stat.isSymbolicLink() && own(stat) && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600;
}
function assertExistingFile(file) {
  try {
    if (!safeFile(fs.lstatSync(file))) fail('STARTUP_STATUS_UNSAFE_FILE');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
function normalizedState(record = {}) {
  const value = record && typeof record === 'object' && !Array.isArray(record) ? record : {};
  const code = normalizeStartupCode(value.code);
  const [defaultPhase, defaultStatus] = DEFAULTS[code];
  // The fixed code owns its status; callers cannot label a failure as ready.
  const result = {
    status: defaultStatus,
    phase: PHASES.has(value.phase) ? value.phase : defaultPhase,
    code
  };
  if (Number.isInteger(value.exitCode) && value.exitCode >= 0 && value.exitCode <= 255) result.exitCode = value.exitCode;
  if (SIGNALS.has(value.signal)) result.signal = value.signal;
  if (BACKENDS.has(value.backend)) result.backend = value.backend;
  return result;
}
function validTimestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function createStartupStatus({ home, env = process.env, manifest } = {}) {
  if (!validManifest(manifest)) fail('STARTUP_STATUS_MANIFEST_INVALID');
  const settings = env && typeof env === 'object' && !Array.isArray(env) ? env : {};
  const selectedHome = home ?? settings.HOME ?? os.homedir();
  const stateRoot = settings.XDG_STATE_HOME || (typeof selectedHome === 'string' ? path.join(selectedHome, '.local/state') : null);
  if (typeof stateRoot !== 'string' || stateRoot.length > 4096 || !path.isAbsolute(stateRoot) || stateRoot.includes('\0')) fail('STARTUP_STATUS_DIRECTORY_INVALID');
  const base = path.resolve(stateRoot);
  safeDirectory(base, true);
  const directory = path.join(base, 'netflix-tv-appimage');
  safeDirectory(directory, true);
  fs.chmodSync(directory, 0o700);
  const file = path.join(directory, `startup-${manifest.channel}.json`);
  assertExistingFile(file);
  const metadata = Object.freeze({ schemaVersion: 1, version: manifest.version, channel: manifest.channel, sourceRevision: manifest.sourceRevision });

  function write(record) {
    assertPrivateDirectory(directory);
    assertExistingFile(file);
    const result = { ...metadata, ...normalizedState(record), updatedAt: new Date().toISOString() };
    const bytes = Buffer.from(JSON.stringify(result) + '\n');
    if (bytes.length > MAX_REPORT_BYTES) fail('STARTUP_STATUS_TOO_LARGE');
    const temporary = path.join(directory, `.startup-${metadata.channel}-${process.pid}-${randomUUID()}.tmp`);
    let fd, created = false;
    try {
      fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      created = true;
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
      fs.closeSync(fd); fd = undefined;
      assertPrivateDirectory(directory);
      assertExistingFile(file);
      fs.renameSync(temporary, file);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      if (created) {
        try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    return result;
  }

  function read() {
    assertPrivateDirectory(directory);
    assertExistingFile(file);
    let fd;
    try {
      try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      const stat = fs.fstatSync(fd);
      if (!safeFile(stat)) fail('STARTUP_STATUS_UNSAFE_FILE');
      if (stat.size < 1 || stat.size > MAX_REPORT_BYTES) return null;
      const buffer = Buffer.alloc(MAX_REPORT_BYTES + 1);
      let count = 0;
      while (count < buffer.length) {
        const bytes = fs.readSync(fd, buffer, count, buffer.length - count, null);
        if (!bytes) break;
        count += bytes;
      }
      if (count > MAX_REPORT_BYTES) return null;
      let value;
      try { value = JSON.parse(buffer.subarray(0, count).toString('utf8')); } catch { return null; }
      if (!value || Array.isArray(value) || value.schemaVersion !== 1 || !validManifest(value) || value.channel !== metadata.channel || !validTimestamp(value.updatedAt)) return null;
      return { schemaVersion: 1, version: value.version, channel: value.channel, sourceRevision: value.sourceRevision, ...normalizedState(value), updatedAt: value.updatedAt };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  return Object.freeze({ file, write, read });
}

module.exports = { createStartupStatus, normalizeStartupCode };
