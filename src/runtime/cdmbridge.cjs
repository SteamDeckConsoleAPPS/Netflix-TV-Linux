'use strict';
const net = require('net');
const { constants: bufferConstants } = require('node:buffer');
const SOCK = require('path').join(process.env.NETFLIX_TV_RUNTIME_DIR, 'cdm.sock');
const OP = { PING: 1, CREATE: 2, UPDATE: 3, CLOSE: 4, SET_INIT: 5, DECRYPT: 6, SET_CERT: 7, VDEC_SEG: 8 };
const { stages } = require('../core/playback-stages.cjs');

function responseParser(complete) {
  const header = Buffer.alloc(8), length = Buffer.alloc(4);
  let headerBytes = 0, lengthBytes = 0, status, count, remaining = null, payloadBytes = 0, segments = [], rets = [], done = false;
  const invalid = () => Object.assign(new Error('Invalid CDM response framing.'), { code: 'CDM_IPC_PROTOCOL' });
  function payloadComplete() {
    rets.push(segments.length === 1 ? segments[0] : segments.length ? Buffer.concat(segments, payloadBytes) : Buffer.alloc(0));
    segments = []; payloadBytes = 0; remaining = null; lengthBytes = 0;
    if (rets.length === count) { done = true; complete({ status, rets }); rets = []; }
  }
  return {
    feed(data) {
      let offset = 0;
      while (!done && offset < data.length) {
        if (headerBytes < 8) {
          const bytes = Math.min(8 - headerBytes, data.length - offset);
          data.copy(header, headerBytes, offset, offset + bytes); headerBytes += bytes; offset += bytes;
          if (headerBytes < 8) continue;
          status = header.readInt32LE(0); count = header.readUInt32LE(4);
          // All current native operations return at most three arguments. Keep
          // the native protocol's existing sixteen-argument envelope generous.
          if (count > 16) throw invalid();
          if (count === 0) { done = true; complete({ status, rets: [] }); continue; }
        }
        if (remaining === null) {
          const bytes = Math.min(4 - lengthBytes, data.length - offset);
          data.copy(length, lengthBytes, offset, offset + bytes); lengthBytes += bytes; offset += bytes;
          if (lengthBytes < 4) continue;
          remaining = length.readUInt32LE(0);
          if (remaining > bufferConstants.MAX_LENGTH) throw invalid();
          // Do not allocate an advertised payload until its actual bytes arrive.
          if (remaining === 0) { payloadComplete(); continue; }
        }
        const bytes = Math.min(remaining, data.length - offset);
        if (!bytes) continue;
        segments.push(data.subarray(offset, offset + bytes));
        offset += bytes; remaining -= bytes; payloadBytes += bytes;
        if (remaining === 0) payloadComplete();
      }
    },
    clear() { done = true; segments = []; rets = []; },
  };
}

function call(op, args) {
  const stage = ({2:'CDM_CREATE',3:'CDM_UPDATE',6:'CDM_DECRYPT',8:'CDM_DECODE'})[op];
  if(stage) stages.mark(stage+'_CALL');
  return new Promise((res, rej) => {
    const parts = [Buffer.alloc(8)];
    parts[0].writeUInt32LE(op, 0); parts[0].writeUInt32LE(args.length, 4);
    for (const a of args) { const b = Buffer.from(a); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); parts.push(h, b); }
    const c = net.connect(SOCK); let done = false;
    const parser = responseParser(result => { if (!done) { done = true; if(stage) stages.mark(stage+(result.status===0?'_OK':'_FAILED')); c.destroy(); res(result); } });
    const fail = error => { if (!done) { done = true; if(stage) stages.mark(stage+'_FAILED'); parser.clear(); c.destroy(); rej(error); } };
    c.on('data', data => { if (!done) try { parser.feed(data); } catch (error) { fail(error); } });
    c.on('error', fail);
    c.on('close', () => fail(new Error('cdmhost: conexao fechada')));
    try { c.write(Buffer.concat(parts)); } catch (error) { fail(error); }
  });
}
module.exports = { call, OP };
