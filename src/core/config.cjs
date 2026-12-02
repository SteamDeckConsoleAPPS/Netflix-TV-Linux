'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./errors.cjs');
const KEYS = new Set(['bundleManifest', 'caFile', 'seconds', 'headless', 'profile', 'assetsDir', 'nativeDir', 'backend', 'buildId', 'screenshot', 'snapshotFrames', 'displayBackend', 'testInput', 'uiMode', 'videoDecoder', 'frameFormat', 'videoCodecs']);
function validateConfig(value, directory = process.cwd()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_CONFIG', 'Configuration must be an object.');
  for (const key of Object.keys(value)) if (!KEYS.has(key)) fail('INVALID_CONFIG', `Unknown configuration key: ${key}`);
  const result = { seconds: 0, headless: false, profile: 'default', backend: 'tv', uiMode: 'service', videoDecoder: 'software', frameFormat: 'rgba', videoCodecs: 'h264' };
  if (value.seconds !== undefined) {
    if (!Number.isInteger(value.seconds) || value.seconds < 0 || value.seconds > 3600) fail('INVALID_CONFIG', 'seconds must be 0 (until closed) or between 1 and 3600.');
    result.seconds = value.seconds;
  }
  if (value.headless !== undefined) { if (typeof value.headless !== 'boolean') fail('INVALID_CONFIG', 'headless must be boolean.'); result.headless = value.headless; }
  if (value.profile !== undefined) { if (typeof value.profile !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/.test(value.profile)) fail('INVALID_CONFIG', 'Invalid local profile name.'); result.profile = value.profile; }
  if (value.testInput !== undefined) { if (typeof value.testInput !== 'string' || value.testInput.length > 300 || !/^[0-9]+:(?:left|right|up|down|enter|back)(?:,[0-9]+:(?:left|right|up|down|enter|back))*$/.test(value.testInput)) fail('INVALID_CONFIG', 'Invalid bounded test input.'); result.testInput = value.testInput; }
  if (value.backend !== undefined) { if (!['tv', 'diagnostic'].includes(value.backend)) fail('INVALID_CONFIG', 'Invalid backend.'); result.backend = value.backend; }
  if (value.uiMode !== undefined) { if (!['service', 'modern'].includes(value.uiMode)) fail('INVALID_CONFIG', 'uiMode must be service or modern.'); result.uiMode = value.uiMode; }
  if (value.videoDecoder !== undefined) { if (!['software', 'nvdec'].includes(value.videoDecoder)) fail('INVALID_CONFIG', 'videoDecoder must be software or nvdec.'); result.videoDecoder = value.videoDecoder; }
  if (value.frameFormat !== undefined) { if (!['rgba', 'i420'].includes(value.frameFormat)) fail('INVALID_CONFIG', 'frameFormat must be rgba or i420.'); result.frameFormat = value.frameFormat; }
  if (value.videoCodecs !== undefined) { if (!['h264', 'h264-hevc'].includes(value.videoCodecs)) fail('INVALID_CONFIG', 'videoCodecs must be h264 or h264-hevc.'); result.videoCodecs = value.videoCodecs; }
  if (value.buildId !== undefined) { if (typeof value.buildId !== 'string' || !/^\d{8}_\d{4,8}$/.test(value.buildId)) fail('INVALID_CONFIG', 'Invalid build ID.'); result.buildId = value.buildId; }
  if (value.displayBackend !== undefined) { if (!['x11','wayland','cocoa'].includes(value.displayBackend)) fail('INVALID_CONFIG', 'Invalid display backend.'); result.displayBackend = value.displayBackend; }
  if (value.snapshotFrames !== undefined) { if (!Number.isInteger(value.snapshotFrames) || value.snapshotFrames < 1 || value.snapshotFrames > 108000) fail('INVALID_CONFIG', 'Invalid snapshot frame count.'); result.snapshotFrames = value.snapshotFrames; }
  for (const key of ['bundleManifest', 'caFile', 'assetsDir', 'nativeDir', 'screenshot']) if (value[key] !== undefined) {
    if (typeof value[key] !== 'string' || !value[key] || value[key].includes('\0')) fail('INVALID_CONFIG', `Invalid ${key}.`);
    result[key] = path.resolve(directory, value[key]);
  }
  if (result.videoCodecs === 'h264-hevc' && result.videoDecoder !== 'nvdec') fail('INVALID_CONFIG', 'Experimental HEVC requires the explicit nvdec decoder setting.');
  return result;
}
function readConfig(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) fail('INVALID_CONFIG', 'Configuration must be a regular file of at most 64 KiB.');
  return validateConfig(JSON.parse(fs.readFileSync(file, 'utf8')), path.dirname(path.resolve(file)));
}
module.exports = { readConfig, validateConfig };
