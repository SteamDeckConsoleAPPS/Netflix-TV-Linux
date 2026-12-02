'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
// Fixed strings from this candidate's native CENC parser, never arbitrary errors.
const CENC_ERRORS = new Set([
  'CENC_AMBIGUOUS_INIT',
  'CENC_AUX_BOUNDS',
  'CENC_AUX_CONFLICT',
  'CENC_AUX_COUNT',
  'CENC_AUX_HEADER',
  'CENC_AUX_LENGTH',
  'CENC_AUX_MISSING',
  'CENC_AUX_OFFSET',
  'CENC_AUX_OVERLAPS_SAMPLE',
  'CENC_AUX_PAIR',
  'CENC_AUX_TRUNCATED',
  'CENC_AUX_TYPE_UNSUPPORTED',
  'CENC_BOX_BOUNDS',
  'CENC_CLEAR_ENTRY',
  'CENC_CONSTANT_IV',
  'CENC_DATA_OFFSET',
  'CENC_DUPLICATE_BOX',
  'CENC_DUPLICATE_SBGP',
  'CENC_DUPLICATE_SGPD',
  'CENC_ENCRYPTED_TRACK_MISSING',
  'CENC_ENTRY_TRUNCATED',
  'CENC_ENTRY_UNSUPPORTED',
  'CENC_GROUP_INDEX',
  'CENC_IMPLICIT_BASE_UNSUPPORTED',
  'CENC_IMPLICIT_DATA_OFFSET_UNSUPPORTED',
  'CENC_INIT_MOOV',
  'CENC_INIT_PATH',
  'CENC_IV_SIZE',
  'CENC_MULTI_SAMPLE_DESCRIPTION_UNSUPPORTED',
  'CENC_PATTERN_SCHEME_UNSUPPORTED',
  'CENC_PROTECTION_BOX',
  'CENC_SAMPLE_BOUNDS',
  'CENC_SAMPLE_DESCRIPTION_UNSUPPORTED',
  'CENC_SAMPLE_NOT_MDAT',
  'CENC_SBGP_COUNT',
  'CENC_SBGP_LENGTH',
  'CENC_SBGP_PARAMETER',
  'CENC_SBGP_TRUNCATED',
  'CENC_SBGP_UNSUPPORTED_VERSION',
  'CENC_SCHEME_UNSUPPORTED',
  'CENC_SENC_HEADER',
  'CENC_SENC_LENGTH',
  'CENC_SGPD_COUNT',
  'CENC_SGPD_LENGTH',
  'CENC_SGPD_TRUNCATED',
  'CENC_SGPD_UNSUPPORTED_VERSION',
  'CENC_SINF_MISSING',
  'CENC_STSD_COUNT',
  'CENC_STSD_HEADER',
  'CENC_SUBSAMPLE_COUNT',
  'CENC_SUBSAMPLE_SIZE',
  'CENC_TENC_LENGTH',
  'CENC_TENC_MISSING',
  'CENC_TENC_VERSION',
  'CENC_TFHD_FLAGS',
  'CENC_TFHD_HEADER',
  'CENC_TFHD_LENGTH',
  'CENC_TFHD_MISSING',
  'CENC_TFHD_TRUNCATED',
  'CENC_TRACK_ID',
  'CENC_TRACK_ID_MISSING',
  'CENC_TRUN_HEADER',
  'CENC_TRUN_LENGTH',
  'CENC_TRUN_MISSING',
  'CENC_TRUN_TRUNCATED',
  'CENC_VDEC_NAL_BOUNDS',
  'CENC_VDEC_PROTECTED_NAL_HEADER_UNSUPPORTED',
]);
const STATUS_NAMES = Object.freeze(['SUCCESS', 'NEED_MORE_DATA', 'NO_KEY', 'INITIALIZATION_ERROR', 'DECRYPT_ERROR', 'DECODE_ERROR', 'DEFERRED_INITIALIZATION']);
const safeInteger = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;
function classifyDecryptFailure(value, context = {}) {
  const result = { classification: 'UNCLASSIFIED', trackKind: 'unknown', playerIndex: null, fragmentOrdinal: null };
  try {
    result.trackKind = context.trackKind === 'audio' || context.trackKind === 'video' ? context.trackKind : 'unknown';
    result.playerIndex = safeInteger(context.playerIndex, 255);
    result.fragmentOrdinal = safeInteger(context.fragmentOrdinal, 1000000000);
    let text;
    if (Buffer.isBuffer(value) && value.length <= 96) text = value.toString('utf8');
    else if (typeof value === 'string' && value.length <= 96) text = value;
    if (typeof text !== 'string') return result;
    const match = /^Decrypt status ([0-6])$/.exec(text);
    if (match && match[0] === text) {
      result.classification = 'NATIVE_DECRYPT_STATUS';
      result.nativeStatus = Number(match[1]);
      result.nativeStatusName = STATUS_NAMES[result.nativeStatus];
    } else if (CENC_ERRORS.has(text)) {
      result.classification = 'CENC_METADATA_REJECTED';
      result.cencCode = text;
    } else if (text === 'noinit') result.classification = 'NATIVE_INIT_MISSING';
    else if (text === 'tamanho decriptado inesperado') result.classification = 'DECRYPTED_SIZE_MISMATCH';
  } catch {}
  return result;
}
function classifyInitFailure(value, context = {}) {
  const base = classifyDecryptFailure(value, context);
  const result = { classification: 'UNCLASSIFIED', trackKind: base.trackKind, playerIndex: base.playerIndex, initOrdinal: null, ipcStatus: null };
  try {
    result.initOrdinal = safeInteger(context.initOrdinal, 1000000000);
    result.ipcStatus = safeInteger(context.ipcStatus, 255);
    if (base.classification === 'CENC_METADATA_REJECTED') {
      result.classification = base.classification;
      result.cencCode = base.cencCode;
    } else {
      const text = Buffer.isBuffer(value) && value.length <= 96 ? value.toString('utf8') : (typeof value === 'string' && value.length <= 96 ? value : null);
      const match = typeof text === 'string' && /^InitializeVideoDecoder status ([0-6])$/.exec(text);
      if (match && match[0] === text) {
        result.classification = 'NATIVE_VIDEO_INIT_STATUS';
        result.nativeStatus = Number(match[1]);
        result.nativeStatusName = STATUS_NAMES[result.nativeStatus];
      }
    }
  } catch {}
  return result;
}
function privateFailureReporter(runtimeDir, index, stem, failureCode, phase, classify, keepFirst = false) {
  let file = null, recorded = false;
  if (typeof runtimeDir === 'string' && path.isAbsolute(runtimeDir) && safeInteger(index, 255) !== null) {
    try {
      const st = fs.lstatSync(runtimeDir);
      if (st.isDirectory() && !st.isSymbolicLink() && !(st.mode & 0o077) && (!process.getuid || st.uid === process.getuid())) file = path.join(runtimeDir, stem + index + '.json');
    } catch {}
  }
  return (value, context) => {
    if (!file || (keepFirst && recorded)) return;
    let temporary;
    try {
      const result = { schemaVersion: 1, updatedAt: new Date().toISOString(), failureCode, phase, ...classify(value, context) };
      temporary = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
      const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(result) + '\n'); } finally { fs.closeSync(fd); }
      fs.renameSync(temporary, file);
      recorded = true;
    } catch { if (temporary) try { fs.unlinkSync(temporary); } catch {} }
  };
}
function cdmDecryptFailureReporter(runtimeDir, index) {
  return privateFailureReporter(runtimeDir, index, 'media-cdm-decrypt-failure-', 'CDM_DECRYPT_FAILED', 'DECRYPT', classifyDecryptFailure);
}
function cdmInitFailureReporter(runtimeDir, index) {
  return privateFailureReporter(runtimeDir, index, 'media-cdm-init-failure-', 'CDM_SET_INIT_FAILED', 'SET_INIT', classifyInitFailure, true);
}
module.exports = { classifyDecryptFailure, classifyInitFailure, cdmDecryptFailureReporter, cdmInitFailureReporter };
