'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function bridge(t) {
  const sockets = [], copies = { concatenations: 0, bytes: 0 };
  const buffer = new Proxy(Buffer, { get(target, key) { if (key === 'concat') return (parts, total) => { copies.concatenations++; copies.bytes += total === undefined ? parts.reduce((sum, item) => sum + item.length, 0) : total; return Buffer.concat(parts, total); }; return target[key]; } });
  const context = { module: { exports: {} }, Buffer: buffer, process: { env: { NETFLIX_TV_RUNTIME_DIR: '/private-fixture' } }, require(name) {
    if (name === '../core/playback-stages.cjs') return { stages: require('../src/core/playback-stages.cjs').createStages() };
    if (name === 'net') return { connect() { const socket = new EventEmitter(); socket.writes = []; socket.write = data => { socket.writes.push(data); }; socket.destroy = () => { socket.destroyed = true; socket.emit('close'); }; sockets.push(socket); return socket; } };
    return require(name);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/runtime/cdmbridge.cjs'), 'utf8'), context);
  t.after(() => sockets.forEach(socket => socket.removeAllListeners()));
  return { ...context.module.exports, sockets, copies };
}
function reply(status, values) {
  const header = Buffer.alloc(8); header.writeInt32LE(status); header.writeUInt32LE(values.length, 4);
  const parts = [header];
  for (const value of values) { const size = Buffer.alloc(4); size.writeUInt32LE(value.length); parts.push(size, value); }
  return Buffer.concat(parts);
}
function equal(result, status, values) {
  assert.equal(result.status, status); assert.equal(result.rets.length, values.length);
  values.forEach((value, i) => assert.deepEqual(result.rets[i], value));
}

test('arbitrary header, length and payload boundaries preserve exact status and return buffers', async t => {
  const values = [Buffer.from('first-value'), Buffer.alloc(0), Buffer.from([0, 1, 255, 0])];
  const bytes = reply(-17, values);
  for (let size = 1; size <= bytes.length; size++) {
    const b = bridge(t), pending = b.call(b.OP.VDEC_SEG, [Buffer.from('own-fixture'), '0']);
    const socket = b.sockets[0];
    assert.equal(socket.writes[0].readUInt32LE(0), 8);
    for (let offset = 0; offset < bytes.length; offset += size) socket.emit('data', bytes.subarray(offset, offset + size));
    equal(await pending, -17, values); assert.equal(socket.destroyed, true);
  }
});

test('delayed arguments remain pending until the complete final payload arrives', async t => {
  const b = bridge(t), values = [Buffer.from('one'), Buffer.from('second')], bytes = reply(0, values), pending = b.call(b.OP.PING, []);
  let complete = false; pending.then(() => { complete = true; });
  b.sockets[0].emit('data', bytes.subarray(0, bytes.length - 1));
  await Promise.resolve(); assert.equal(complete, false);
  b.sockets[0].emit('data', bytes.subarray(-1)); equal(await pending, 0, values);
});

test('zero-return replies complete immediately and ignore later socket errors', async t => {
  const b = bridge(t), pending = b.call(b.OP.CLOSE, []), socket = b.sockets[0];
  socket.emit('data', reply(-1, [])); equal(await pending, -1, []);
  socket.emit('error', new Error('late error'));
});

test('close or error before a complete response rejects once and releases the socket', async t => {
  for (const prefix of [Buffer.alloc(0), reply(0, [Buffer.from('partial')]).subarray(0, 13)]) {
    const b = bridge(t), pending = b.call(b.OP.PING, []), socket = b.sockets[0];
    if (prefix.length) socket.emit('data', prefix);
    socket.emit('close'); await assert.rejects(pending, /conexao fechada/);
    assert.equal(socket.destroyed, true);
  }
  const b = bridge(t), pending = b.call(b.OP.PING, []), error = new Error('synthetic socket failure');
  b.sockets[0].emit('error', error); await assert.rejects(pending, value => value === error);
});

test('malformed argument counts are rejected without allocating declared payloads', async t => {
  const b = bridge(t), pending = b.call(b.OP.PING, []), header = Buffer.alloc(8);
  header.writeUInt32LE(0xffffffff, 4); b.sockets[0].emit('data', header);
  await assert.rejects(pending, { code: 'CDM_IPC_PROTOCOL' });
  const other = bridge(t), incomplete = other.call(other.OP.PING, []), declared = Buffer.alloc(12);
  declared.writeUInt32LE(1, 4); declared.writeUInt32LE(0xffffffff, 8);
  other.sockets[0].emit('data', declared); other.sockets[0].emit('close');
  await assert.rejects(incomplete);
  assert.ok(other.copies.bytes < 100);
});

test('a synthetic 12 MiB payload in 64 KiB chunks is assembled once without prefix recopying', async t => {
  const b = bridge(t), values = [Buffer.alloc(12 * 1024 * 1024, 0x5a), Buffer.from('48,-1')], bytes = reply(0, values), pending = b.call(b.OP.VDEC_SEG, []);
  const requestBytes = b.copies.bytes;
  for (let offset = 0; offset < bytes.length; offset += 65536) b.sockets[0].emit('data', bytes.subarray(offset, offset + 65536));
  equal(await pending, 0, values);
  assert.equal(b.copies.bytes - requestBytes, values[0].length);
});
