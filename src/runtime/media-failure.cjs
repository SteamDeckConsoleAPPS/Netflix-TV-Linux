'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FIXED_ERRORS = new Map([
  ['Invalid video dimensions.', 'VIDEO_DIMENSIONS_INVALID'],
  ['Unsupported video frame format.', 'VIDEO_FORMAT_UNSUPPORTED'],
  ['Video frame exceeds the output limit.', 'VIDEO_FRAME_TOO_LARGE'],
  ['Invalid CDM frame response.', 'CDM_RESPONSE_INVALID'],
  ['Invalid CDM frame response length.', 'CDM_RESPONSE_LENGTH'],
  ['Invalid CDM response framing.', 'CDM_IPC_PROTOCOL_INVALID'],
  ['Truncated CDM video frame.', 'CDM_FRAME_TRUNCATED'],
  ['Invalid video frame packet.', 'VIDEO_PACKET_INVALID'],
  ['Video output requires a private owned directory.', 'VIDEO_OUTPUT_DIRECTORY_UNSAFE'],
  ['Incomplete video frame write.', 'VIDEO_OUTPUT_WRITE_INCOMPLETE'],
  ['cdmhost: conexao fechada', 'CDM_SOCKET_CLOSED'],
]);
const ERROR_TYPES = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError']);
const SYSTEM_CODES = new Set(['EPIPE', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOENT', 'ENOMEM', 'EFBIG', 'ENOSPC', 'ERR_OUT_OF_RANGE', 'ERR_BUFFER_OUT_OF_BOUNDS', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_SOCKET_CLOSED', 'ERR_MEMORY_ALLOCATION_FAILED']);
const PHASES = new Set(['SOURCE_READ', 'INITIALIZATION', 'FRAGMENT_METADATA', 'CDM_REQUEST', 'CDM_FRAME_PARSE', 'PRESENTATION_ENQUEUE', 'SOURCE_ENQUEUE', 'PIPE_ADVANCE']);
const OWN_FILES = new Map([
  ...['media.cjs', 'video-output.cjs', 'cdmbridge.cjs', 'media-quality.cjs', 'media-performance.cjs'].map(file => [path.join(__dirname, file), file]),
  [path.resolve(__dirname, '../core/media-budget.cjs'), 'media-budget.cjs'],
]);
function safeMediaException(error, phase) {
  const result = { classification: 'UNKNOWN_EXCEPTION', errorType: 'unknown', phase: PHASES.has(phase) ? phase : 'SOURCE_READ' };
  try {
    result.errorType = ERROR_TYPES.has(error && error.name) ? error.name : 'unknown';
    result.classification = FIXED_ERRORS.get(error && error.message) || 'UNKNOWN_EXCEPTION';
    if (SYSTEM_CODES.has(error && error.code)) result.systemCode = error.code;
    const stack = typeof error?.stack === 'string' ? error.stack.slice(0, 16384).split('\n').slice(1, 17) : [];
    for (const line of stack) {
      if (!/^\s*at\s/.test(line)) continue;
      for (const [absolute, basename] of OWN_FILES) {
        const escaped = absolute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = new RegExp('(?:\\s|\\()' + escaped + ':(\\d{1,6}):(\\d{1,5})(?:\\)|\\s|$)').exec(line);
        if (match && +match[1] > 0 && +match[2] > 0) { result.source = { file: basename, line: +match[1], column: +match[2] }; return result; }
      }
    }
  } catch {}
  return result;
}
function mediaFailureReporter(runtimeDir, index) {
  let file = null;
  if (runtimeDir && path.isAbsolute(runtimeDir) && Number.isInteger(index) && index >= 0) {
    try { const stat = fs.lstatSync(runtimeDir); if (stat.isDirectory() && !stat.isSymbolicLink() && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid())) file = path.join(runtimeDir, 'media-pipeline-failure-' + index + '.json'); } catch {}
  }
  return (error, phase) => {
    if (!file) return;
    const result = { schemaVersion: 1, updatedAt: new Date().toISOString(), failureCode: 'VIDEO_PIPELINE_FAILED', ...safeMediaException(error, phase) };
    const temporary = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
    try { const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); try { fs.writeFileSync(fd, JSON.stringify(result) + '\n'); } finally { fs.closeSync(fd); } fs.renameSync(temporary, file); }
    catch { try { fs.unlinkSync(temporary); } catch {} }
  };
}
module.exports = { safeMediaException, mediaFailureReporter };
