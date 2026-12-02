'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fail } = require('./errors.cjs');
function appPaths(env = process.env) {
  const home = env.HOME || os.homedir();
  const base = (key, fallback) => path.join(env[key] || path.join(home, fallback), 'netflix-tv');
  if (process.platform === 'darwin') return Object.freeze({ config: base('XDG_CONFIG_HOME', 'Library/Application Support'), data: base('XDG_DATA_HOME', 'Library/Application Support'), cache: base('XDG_CACHE_HOME', 'Library/Caches'), state: base('XDG_STATE_HOME', 'Library/Logs') });
  return Object.freeze({ config: base('XDG_CONFIG_HOME', '.config'), data: base('XDG_DATA_HOME', '.local/share'), cache: base('XDG_CACHE_HOME', '.cache'), state: base('XDG_STATE_HOME', '.local/state') });
}
function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_DIRECTORY', 'Application directory must be owned by the current user.');
  fs.chmodSync(directory, 0o700);
  return directory;
}
function createRunDirectory(directory) { ensurePrivateDirectory(directory); return fs.mkdtempSync(path.join(directory, 'run-')); }
function createFrameDirectory(runtime, sharedMemoryRoot = '/dev/shm') {
  if (process.platform === 'darwin' && sharedMemoryRoot === '/dev/shm') return fs.mkdtempSync(path.join(runtime, 'frames-'));
  try {
    const root = ensurePrivateDirectory(path.join(sharedMemoryRoot, `netflix-tv-${process.getuid?.() ?? 'local'}`));
    return createRunDirectory(root);
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EROFS', 'ENOSPC'].includes(error.code)) throw error;
    return ensurePrivateDirectory(path.join(runtime, 'frames'));
  }
}
function requireFrameDirectory(env = process.env) {
  const directory = env.NETFLIX_TV_FRAME_DIR;
  if (!directory || !path.isAbsolute(directory)) fail('FRAME_DIRECTORY_REQUIRED', 'An explicit private video frame directory is required.');
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_DIRECTORY', 'Video frames require an owned private directory.');
  return directory;
}
module.exports = { appPaths, ensurePrivateDirectory, createRunDirectory, createFrameDirectory, requireFrameDirectory };
