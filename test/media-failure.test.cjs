'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { safeMediaException, mediaFailureReporter } = require('../src/runtime/media-failure.cjs');
const { cdmI420Frames } = require('../src/runtime/video-output.cjs');

test('a real owned frame-validator exception reports only its classification and own source location', () => {
  let error; try { const packet = Buffer.alloc(9); packet.writeUInt32BE(4, 0); packet.writeUInt32BE(4, 4); cdmI420Frames(packet); } catch (caught) { error = caught; }
  const result = safeMediaException(error, 'CDM_FRAME_PARSE');
  assert.equal(result.classification, 'CDM_FRAME_TRUNCATED'); assert.equal(result.errorType, 'RangeError'); assert.equal(result.phase, 'CDM_FRAME_PARSE');
  assert.equal(result.source.file, 'video-output.cjs'); assert.ok(result.source.line > 0); assert.ok(result.source.column > 0);
  assert.equal(JSON.stringify(result).includes(__dirname), false); assert.equal(Object.hasOwn(result, 'message'), false); assert.equal(Object.hasOwn(result, 'stack'), false);
});

test('private messages, remote stacks, custom codes and original-UI source names are never copied', () => {
  const secret = 'https://private.invalid/?token=secret&title=private';
  const error = { name: 'RangeError', code: secret, message: secret, stack: 'RangeError: ' + secret + '\n    at account (' + secret + ':1:2)\n    at profile (/private/home/player.js:1:2)' };
  assert.deepEqual(safeMediaException(error, secret), { classification: 'UNKNOWN_EXCEPTION', errorType: 'RangeError', phase: 'SOURCE_READ' });
  const system = new Error(secret); system.code = 'ERR_OUT_OF_RANGE'; assert.equal(safeMediaException(system, 'FRAGMENT_METADATA').systemCode, 'ERR_OUT_OF_RANGE');
  const socket = new Error('cdmhost: conexao fechada'); assert.equal(safeMediaException(socket, 'CDM_REQUEST').classification, 'CDM_SOCKET_CLOSED');
  const protocol = Object.assign(new Error('Invalid CDM response framing.'), { code: 'CDM_IPC_PROTOCOL' });
  const diagnostic = safeMediaException(protocol, 'CDM_REQUEST');
  assert.equal(diagnostic.classification, 'CDM_IPC_PROTOCOL_INVALID');
  assert.equal(Object.hasOwn(diagnostic, 'message'), false);
});

test('failure reports are owned private bounded metadata without error payloads', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflix-failure-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = mediaFailureReporter(dir, 0), error = new TypeError('secret token account title license'); error.code = 'ECONNRESET';
  record(error, 'CDM_REQUEST'); const file = path.join(dir, 'media-pipeline-failure-0.json'), text = fs.readFileSync(file, 'utf8'), result = JSON.parse(text);
  assert.equal(result.failureCode, 'VIDEO_PIPELINE_FAILED'); assert.equal(result.systemCode, 'ECONNRESET'); assert.equal(text.includes('secret'), false); assert.equal(text.includes('license'), false); assert.equal(text.includes(dir), false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600); assert.ok(text.length < 2048); assert.deepEqual(fs.readdirSync(dir), ['media-pipeline-failure-0.json']);
});
