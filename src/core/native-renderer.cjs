'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ensurePrivateDirectory } = require('./paths.cjs');
const { fail } = require('./errors.cjs');
function number(value, fallback = 0) { const result = Number(value); return Number.isFinite(result) ? Math.min(100000, Math.max(-100000, result)) : fallback; }
function serializeScene(root, { width = 1280, height = 720 } = {}, assets = new Set()) {
  const lines = [`VIEW ${Math.trunc(number(width, 1280))} ${Math.trunc(number(height, 720))}`, 'SPLASH 1 1']; const seen = new Set();
  function visit(widget, depth) {
    if (!widget) return;
    if (depth > 64 || seen.has(widget) || seen.size >= 4096) fail('SCENE_LIMIT', 'Scene tree exceeds native limits.');
    seen.add(widget); const properties = widget.properties || {}; if (properties.visible === false) return;
    const color = Number.isInteger(properties.color) ? (properties.color >>> 0).toString(16) : '00000000';
    lines.push(`W ${depth} ${number(properties.x)} ${number(properties.y)} ${Math.max(0, number(properties.width))} ${Math.max(0, number(properties.height))} ${color} ${Math.min(1, Math.max(0, number(properties.opacity, 1)))} ${number(properties.scale, 1)}`);
    if (properties.textAsset !== undefined) { if (!assets.has(properties.textAsset) || /\s/.test(properties.textAsset)) fail('UNREGISTERED_ASSET', 'Scene texture must be registered by the native provider.'); lines.push(`T ${properties.textAsset}`); }
    if (properties.cornerRadius !== undefined) lines.push(`K ${Math.max(0, number(properties.cornerRadius))}`);
    for (const child of widget.children || []) visit(child, depth + 1);
  }
  visit(root, 0); return lines.join('\n') + '\n';
}
class NativeRenderer {
  constructor({ executable, runtimeDirectory, input, onError = () => {}, snapshot, snapshotFrames = 90 }) {
    this.directory = ensurePrivateDirectory(runtimeDirectory); this.sceneFile = path.join(this.directory, 'scene.txt');
    this.input = input; this.onError = onError; this.closed = false; this.assets = new Set();
    if (!path.isAbsolute(executable)) fail('NATIVE_EXECUTABLE', 'Native renderer path must be absolute.');
    const stat = fs.lstatSync(executable);
    if (!stat.isFile() || stat.isSymbolicLink() || !(stat.mode & 0o111)) fail('NATIVE_EXECUTABLE', 'Native renderer is not an executable regular file.');
    fs.writeFileSync(this.sceneFile, serializeScene(null), { mode: 0o600, flag: 'wx' });
    const env = { PATH: '/usr/bin:/bin', HOME: this.directory, NETFLIX_TV_RUNTIME_DIR: this.directory, NOSPLASH: '1', WINDOW_STATE: path.join(this.directory, 'window-state.txt') };
    for (const name of ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'LANG', 'SDL_VIDEODRIVER']) if (process.env[name]) env[name] = process.env[name];
    if (snapshot) { env.SNAP = snapshot; env.SNAPFRAMES = String(snapshotFrames); }
    this.child = spawn(executable, [this.sceneFile], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    this.child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8'); if (buffer.length > 65536) { buffer = ''; onError('NATIVE_INPUT_LIMIT'); return; }
      let index; while ((index = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, index); buffer = buffer.slice(index + 1); const key = /^KEY (\w+) ([01]) ([01])$/.exec(line); const text = /^TXT (\d+)$/.exec(line); try { if (key) input.dispatch(key[1], key[2] === '1', key[3] === '1'); else if (text) input.text(Number(text[1])); } catch { onError('NATIVE_INPUT_CALLBACK'); } }
    });
    // Native diagnostics may include private paths; expose only a bounded error category.
    let stderrBytes = 0; this.child.stderr.on('data', chunk => { stderrBytes += chunk.length; if (stderrBytes > 262144) this.child.kill('SIGTERM'); });
    this.child.once('error', () => onError('NATIVE_RENDERER_START'));
    this.child.once('exit', (code, signal) => { if (!this.closed && (code || signal)) onError('NATIVE_RENDERER_EXIT'); });
  }
  registerAsset(file) {
    const resolved = fs.realpathSync(file); const stat = fs.lstatSync(file);
    if (!resolved.startsWith(this.directory + path.sep) || !stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024 || /\s/.test(file)) fail('UNREGISTERED_ASSET', 'Native texture must be a regular private run asset.');
    const header = Buffer.alloc(8); const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); try { if (fs.readSync(descriptor, header, 0, 8, 0) !== 8) fail('UNREGISTERED_ASSET', 'Native texture is truncated.'); } finally { fs.closeSync(descriptor); }
    const width = header.readUInt32LE(0), height = header.readUInt32LE(4);
    if (!width || !height || width > 2048 || height > 2048 || stat.size !== 8 + width * height * 4) fail('UNREGISTERED_ASSET', 'Native texture has invalid dimensions.');
    this.assets.add(file); return file;
  }
  render(root, dimensions) {
    if (this.closed) fail('RENDERER_CLOSED', 'Renderer is closed.');
    const encoded = serializeScene(root, dimensions, this.assets); const temporary = this.sceneFile + '.next';
    fs.writeFileSync(temporary, encoded, { mode: 0o600, flag: 'w' }); fs.renameSync(temporary, this.sceneFile); return { widgetsEncoded: encoded.split('\n').filter(line => line.startsWith('W ')).length };
  }
  close() { if (this.closed) return; this.closed = true; if (this.child.exitCode === null) { this.child.kill('SIGTERM'); const timer = setTimeout(() => { if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL'); }, 2000); timer.unref(); this.child.once('exit', () => clearTimeout(timer)); } }
}
module.exports = { NativeRenderer, serializeScene };
