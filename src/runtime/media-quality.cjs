const fs = require('node:fs');
const path = require('node:path');

function boxes(data, start = 0, end = data.length) {
  const out = [];
  for (let at = start; at + 8 <= end;) {
    let size = data.readUInt32BE(at), header = 8;
    if (size === 1) {
      if (at + 16 > end) return [];
      size = Number(data.readBigUInt64BE(at + 8)); header = 16;
    } else if (size === 0) size = end - at;
    if (!Number.isSafeInteger(size) || size < header || at + size > end) return [];
    out.push({ type: data.toString('latin1', at + 4, at + 8), start: at + header, end: at + size });
    at += size;
  }
  return out;
}
const children = (data, box) => boxes(data, box.start, box.end);

function initialization(data, kind) {
  const moov = boxes(data).find(box => box.type === 'moov');
  if (!moov) return null;
  const entries = children(data, moov), defaults = new Map();
  const mvex = entries.find(box => box.type === 'mvex');
  if (mvex) for (const box of children(data, mvex)) {
    if (box.type === 'trex' && box.end - box.start >= 20) defaults.set(data.readUInt32BE(box.start + 4), data.readUInt32BE(box.start + 12));
  }
  for (const track of entries.filter(box => box.type === 'trak')) {
    const parts = children(data, track), tkhd = parts.find(box => box.type === 'tkhd'), mdia = parts.find(box => box.type === 'mdia');
    if (!tkhd || !mdia || tkhd.end - tkhd.start < 24) continue;
    const metadata = children(data, mdia), mdhd = metadata.find(box => box.type === 'mdhd'), hdlr = metadata.find(box => box.type === 'hdlr');
    if (!mdhd || !hdlr || hdlr.end - hdlr.start < 12) continue;
    const handler = data.toString('latin1', hdlr.start + 8, hdlr.start + 12);
    if (handler !== (kind === 'video' ? 'vide' : 'soun')) continue;
    const timescaleAt = mdhd.start + (data[mdhd.start] === 1 ? 20 : 12);
    const trackAt = tkhd.start + (data[tkhd.start] === 1 ? 20 : 12);
    if (timescaleAt + 4 > mdhd.end || trackAt + 4 > tkhd.end) continue;
    const timescale = data.readUInt32BE(timescaleAt), id = data.readUInt32BE(trackAt);
    if (timescale) return { timescale, id, duration: defaults.get(id) || 0 };
  }
  return null;
}

function fragmentRanges(data, init, offset) {
  const ranges = [];
  for (const moof of boxes(data).filter(box => box.type === 'moof')) for (const traf of children(data, moof).filter(box => box.type === 'traf')) {
    const parts = children(data, traf), tfhd = parts.find(box => box.type === 'tfhd'), tfdt = parts.find(box => box.type === 'tfdt');
    if (!tfhd || !tfdt || tfhd.end - tfhd.start < 8 || tfdt.end - tfdt.start < 8) continue;
    if (data.readUInt32BE(tfhd.start + 4) !== init.id) continue;
    const flags = data.readUInt32BE(tfhd.start) & 0xffffff;
    let at = tfhd.start + 8 + ((flags & 1) ? 8 : 0) + ((flags & 2) ? 4 : 0), duration = init.duration;
    if (flags & 8) { if (at + 4 > tfhd.end) continue; duration = data.readUInt32BE(at); }
    if (data[tfdt.start] === 1 && tfdt.end - tfdt.start < 12) continue;
    let decode = data[tfdt.start] === 1 ? Number(data.readBigUInt64BE(tfdt.start + 4)) : data.readUInt32BE(tfdt.start + 4);
    if (!Number.isSafeInteger(decode)) continue;
    for (const trun of parts.filter(box => box.type === 'trun')) {
      if (trun.end - trun.start < 8) break;
      const flags = data.readUInt32BE(trun.start) & 0xffffff, count = data.readUInt32BE(trun.start + 4);
      at = trun.start + 8 + ((flags & 1) ? 4 : 0) + ((flags & 4) ? 4 : 0);
      const fields = [0x100, 0x200, 0x400, 0x800].filter(flag => flags & flag).length;
      if (at > trun.end || (fields && count > Math.floor((trun.end - at) / (fields * 4))) || count > 1000000) break;
      for (let n = 0; n < count; n++) {
        const dur = flags & 0x100 ? data.readUInt32BE(at) : duration;
        if (flags & 0x100) at += 4;
        if (flags & 0x200) at += 4;
        if (flags & 0x400) at += 4;
        const composition = flags & 0x800 ? (data[trun.start] === 1 ? data.readInt32BE(at) : data.readUInt32BE(at)) : 0;
        if (flags & 0x800) at += 4;
        if (!dur) return [];
        ranges.push([(decode + composition) / init.timescale + offset, (decode + composition + dur) / init.timescale + offset]);
        decode += dur;
      }
    }
  }
  return ranges;
}

function merge(ranges) {
  const out = [];
  for (const range of ranges.sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && range[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], range[1]);
    else out.push(range.slice());
  }
  return out;
}

function bufferRanges(buffer) {
  let init = null;
  const ranges = [];
  for (const part of buffer.parts) {
    const data = part.kind === 'data' ? part.data : part.req && part.req.body;
    if (!Buffer.isBuffer(data)) break;
    const next = initialization(data, buffer.type);
    if (next) { init = next; continue; }
    if (!init) continue;
    const offset = part.off && part.off[1] ? part.off[0] / part.off[1] : 0;
    if (Number.isFinite(offset)) for (const range of fragmentRanges(data, init, offset)) ranges.push(range);
  }
  return merge(ranges);
}

// NRDJS converts native player PTS using Timestamp(value, 1000): this API uses milliseconds.
// Its foreground/resume consumer accepts one interval, so never span a buffered gap.
function sourceTimeRange(source, buffers, positionMs) {
  if (!source) return { success: false };
  const active = source.buffers.map(id => buffers.get(id)).filter(Boolean);
  const selected = ['video', 'audio'].map(type => active.find(buffer => buffer.type === type)).filter(Boolean);
  if (!selected.length) return { success: false };
  let ranges = bufferRanges(selected[0]);
  for (const buffer of selected.slice(1)) {
    const other = bufferRanges(buffer), intersection = [];
    for (const a of ranges) for (const b of other) {
      const start = Math.max(a[0], b[0]), end = Math.min(a[1], b[1]);
      if (end > start) intersection.push([start, end]);
    }
    ranges = merge(intersection);
  }
  const ms = ranges.map(([start, end]) => [Math.ceil(start * 1000), Math.floor(end * 1000)]).filter(([start, end]) => end > start);
  const range = ms.find(([start, end]) => Number.isFinite(positionMs) && start <= positionMs && positionMs < end) || ms.find(([, end]) => !Number.isFinite(positionMs) || end > positionMs);
  return range ? { success: true, startPts: range[0], endPts: range[1] } : { success: false };
}

function qualityTelemetry(runtimeDir, playerIndex) {
  let state, lastWrite = 0;
  const file = runtimeDir && Number.isInteger(playerIndex) && playerIndex >= 0 ? path.join(runtimeDir, 'media-quality-' + playerIndex + '.json') : null;
  const write = (force = false) => {
    const now = Date.now();
    if (!file || (!force && now - lastWrite < 2000)) return;
    lastWrite = now;
    const temporary = file + '.tmp-' + process.pid;
    try {
      const fd = fs.openSync(temporary, 'w', 0o600);
      try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, JSON.stringify({ schemaVersion: 1, updatedAt: new Date(now).toISOString(), ...state }) + '\n'); }
      finally { fs.closeSync(fd); }
      fs.renameSync(temporary, file);
    } catch { try { fs.unlinkSync(temporary); } catch {} }
  };
  const api = {
    reset() { state = { width: null, height: null, decodedFrames: 0, submittedFrames: 0, droppedFrames: 0 }; lastWrite = 0; },
    decoded(size) { state.width = size.w; state.height = size.h; state.decodedFrames++; write(); },
    submitted() { state.submittedFrames++; write(); },
    dropped() { state.droppedFrames++; write(); },
    flush() { write(true); },
  };
  api.reset(); return api;
}

module.exports = { sourceTimeRange, qualityTelemetry };
