'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./errors.cjs');

const MAX_BYTES = 128 * 1024;
const CODECS = new Set(['h264', 'hevc', 'av1', 'vp9', 'unknown']);
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const dimension = value => Number.isInteger(value) && value > 0 && value <= 16384;
const counter = value => Number.isSafeInteger(value) && value >= 0;
const isUhd = value => value.width >= 3840 && value.height >= 2160;

function representation(value) {
  if (!object(value) || !dimension(value.width) || !dimension(value.height) || !Number.isFinite(value.bitsPerSecond) || value.bitsPerSecond <= 0 || value.bitsPerSecond > 1000000000 || !CODECS.has(value.codec)) return null;
  return { width: value.width, height: value.height, bitsPerSecond: value.bitsPerSecond, codec: value.codec };
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : null;
}

function readReport(file) {
  let descriptor;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o022)) return { state: 'invalid', reason: 'unsafe-file' };
    if (stat.size < 1 || stat.size > MAX_BYTES) return { state: 'invalid', reason: 'size-limit' };
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(descriptor);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) return { state: 'invalid', reason: 'changed-file' };
    // Bound the actual read too: a file that grows after stat cannot cause an unbounded allocation.
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(descriptor, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size || fs.fstatSync(descriptor).size !== length) return { state: 'invalid', reason: 'changed-file' };
    return { data: JSON.parse(bytes.subarray(0, length).toString('utf8')) };
  } catch (error) {
    return error.code === 'ENOENT' ? { state: 'missing' } : { state: 'invalid', reason: 'unreadable-or-invalid-json' };
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

function summarize(report, kind, now, maxAgeMs) {
  const unknown = { state: report.state || 'invalid', updatedAt: null, ageMs: null, uhd: 'unknown' };
  if (!report.data) return report.reason ? { ...unknown, reason: report.reason } : unknown;
  const data = report.data, time = object(data) && data.schemaVersion === 1 ? timestamp(data.updatedAt) : null;
  if (time === null) return { ...unknown, reason: 'invalid-schema' };
  let details, hasUhd, hasEvidence = true;
  if (kind === 'offered') {
    if (!Array.isArray(data.representations) || data.representations.length > 512) return { ...unknown, reason: 'invalid-schema' };
    const entries = data.representations.map(representation);
    if (entries.some(value => value === null)) return { ...unknown, reason: 'invalid-schema' };
    const largest = entries.slice().sort((a, b) => b.width * b.height - a.width * a.height || b.height - a.height || b.width - a.width || b.bitsPerSecond - a.bitsPerSecond)[0];
    details = { representationCount: entries.length, maximumRepresentation: largest || null, codecs: [...new Set(entries.map(value => value.codec))].sort(), uhdRepresentationCount: entries.filter(isUhd).length };
    hasEvidence = entries.length > 0; hasUhd = entries.some(isUhd);
  } else if (kind === 'selected') {
    details = representation(data.selection);
    if (!details) return { ...unknown, reason: 'invalid-schema' };
    hasUhd = isUhd(details);
  } else {
    if (!dimension(data.width) || !dimension(data.height) || !counter(data.decodedFrames) || !counter(data.submittedFrames) || !counter(data.droppedFrames) || data.submittedFrames + data.droppedFrames > data.decodedFrames) return { ...unknown, reason: 'invalid-schema' };
    details = { width: data.width, height: data.height, decodedFrames: data.decodedFrames, submittedFrames: data.submittedFrames, droppedFrames: data.droppedFrames };
    hasEvidence = data.decodedFrames > 0; hasUhd = isUhd(details);
  }
  const ageMs = now - time, state = ageMs < 0 ? 'future' : ageMs > maxAgeMs ? 'stale' : 'current';
  return { state, updatedAt: new Date(time).toISOString(), ageMs, uhd: state !== 'current' || !hasEvidence ? 'unknown' : hasUhd ? 'observed' : 'not-observed', ...details };
}

function readPlaybackStatus(runtimeDir, { now = Date.now(), maxAgeMs = 30000 } = {}) {
  if (!path.isAbsolute(runtimeDir || '')) fail('PLAYBACK_RUNTIME_REQUIRED', 'An explicit absolute runtime directory is required.');
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 24 * 60 * 60 * 1000) fail('PLAYBACK_STATUS_OPTIONS', 'Invalid freshness settings.');
  let directory;
  try { directory = fs.lstatSync(runtimeDir); } catch { fail('PLAYBACK_RUNTIME_UNAVAILABLE', 'The runtime directory is unavailable.'); }
  if (!directory.isDirectory() || directory.isSymbolicLink() || (process.getuid && directory.uid !== process.getuid()) || (directory.mode & 0o077)) fail('PLAYBACK_RUNTIME_UNSAFE', 'The runtime directory must be owned and private.');
  return {
    schemaVersion: 1, evidenceOnly: true, sameTitleCorrelation: false,
    generatedAt: new Date(now).toISOString(), maxAgeMs,
    offered: summarize(readReport(path.join(runtimeDir, 'playback-offer.json')), 'offered', now, maxAgeMs),
    selected: summarize(readReport(path.join(runtimeDir, 'playback-selection.json')), 'selected', now, maxAgeMs),
    decoded: summarize(readReport(path.join(runtimeDir, 'media-quality-0.json')), 'decoded', now, maxAgeMs),
  };
}

module.exports = { readPlaybackStatus };
