
const https = require('https'), http = require('http'), fs = require('fs'), path = require('path');
const { sourceTimeRange, qualityTelemetry } = require('./media-quality.cjs');
const { STREAMING_POOL_BYTES, createMediaBufferBudget } = require('../core/media-budget.cjs');
const { mediaPerformance } = require('./media-performance.cjs');
const { mediaFailureReporter } = require('./media-failure.cjs');
const { cdmDecryptFailureReporter, cdmInitFailureReporter } = require('./cdm-decrypt-diagnostic.cjs');
const { MAX_PAYLOAD_BYTES, frameLayout, cdmI420Frames, writeVideoFrame, ffmpegVideoPlan, decoderTelemetry, mp4VideoMetadata, fragmentSampleDescriptions, mp4MediaFacts, decodeFailureReporter } = require('./video-output.cjs');
const DUMP = process.env.MEDIADUMP || null;
if (DUMP) fs.mkdirSync(DUMP, { recursive: true });
const agent = { 'https:': new https.Agent({ keepAlive: true, maxSockets: 8 }), 'http:': new http.Agent({ keepAlive: true, maxSockets: 8 }) };

const CHILDREN = new Set();
const killAll = () => { for (const c of CHILDREN) { try { c.kill('SIGKILL'); } catch {} } CHILDREN.clear(); };
process.on('exit', killAll);
for (const sg of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sg, () => { killAll(); process.exit(0); });

function mdhdTimescale(buf) { const i = buf.indexOf('mdhd'); if (i < 0) return 0; const v = buf[i + 4]; return buf.readUInt32BE(i + 4 + (v === 1 ? 20 : 12)); }
function tfdtSec(buf, ts) { const i = buf.indexOf('tfdt'); if (i < 0 || !ts) return undefined; const v = buf[i + 4]; const t = v === 1 ? Number(buf.readBigUInt64BE(i + 8)) : buf.readUInt32BE(i + 8); return t / ts; }

function segFps(buf, ts) { if (!ts) return 0; let dur = 0;
  const i = buf.indexOf('tfhd'); if (i > 0) { const fl = buf.readUInt32BE(i + 4) & 0xffffff; let o = i + 12; if (fl & 1) o += 8; if (fl & 2) o += 4; if (fl & 8) { dur = buf.readUInt32BE(o); } }
  const j = buf.indexOf('trun'); if (j > 0) { const fl = buf.readUInt32BE(j + 4) & 0xffffff; let o = j + 12; if (fl & 1) o += 4; if (fl & 4) o += 4; if ((fl & 0x100) && o + 4 <= buf.length) { const d = buf.readUInt32BE(o); if (d > 0) dur = d; } }
  return dur > 0 ? ts / dur : 0; }

function fragInfo(buf) {
  let n = 0, i = 0, first = null;
  while ((i = buf.indexOf('trun', i)) >= 0) { n += buf.readUInt32BE(i + 8); i += 4; }
  const td = buf.indexOf('tfdt'); if (td >= 0) first = buf[td + 4] === 1 ? Number(buf.readBigUInt64BE(td + 8)) : buf.readUInt32BE(td + 8);
  return { samples: n, tfdt: first };
}
function fixSdi(buf, sampleDescriptionCount = 1) {
  let b = null;
  for (let i = buf.indexOf('tfhd'); i > 0; i = buf.indexOf('tfhd', i + 4)) {
    const fl = buf.readUInt32BE(i + 4) & 0xffffff; if (!(fl & 2)) continue;
    const o = i + 12 + ((fl & 1) ? 8 : 0);
    if (o + 4 <= buf.length) {
      const index = buf.readUInt32BE(o);
      if (index < 1 || index > sampleDescriptionCount) { if (!b) b = Buffer.from(buf); b.writeUInt32BE(1, o); }
    }
  }
  return b || buf;
}

module.exports = function make(ctx) {
  const { mlog, mono, logProxy } = ctx;
  let tid = 0, srcId = 0, bufId = 0;
  const tracks = new Map(), requests = new Map(), sources = new Map(), buffers = new Map(), players = new Map();
  const attachWaiters = new Set();
  const bufferBudget = createMediaBufferBudget();
  let mr;   // proxy nrdp.mediarequest (p/ emitir eventos)


  const ase = (name) => (globalThis.__ASE || {})[name];
  const aseOf = (c) => ({ EAI_AGAIN: 'AS_DNS_TIMEOUT', ENOTFOUND: 'AS_DNS_NOT_FOUND', ECONNREFUSED: 'AS_CONNECTION_REFUSED', ECONNRESET: 'AS_CONNECTION_RESET', ETIMEDOUT: 'AS_CONNECTION_TIMEOUT', ENETUNREACH: 'AS_CONNECTION_NET_UNREACHABLE', EHOSTUNREACH: 'AS_CONNECTION_NO_ROUTE_TO_HOST', ENETDOWN: 'AS_CONNECTION_NETWORK_DOWN', EPIPE: 'AS_CONNECTION_CLOSED' }[c] || 'AS_CONNECTION_ERROR');

  function hasLiveBufferReference(request) {
    for (const buffer of buffers.values()) if (sources.has(buffer.source) && buffer.parts.some(part => part.req === request)) return true;
    return false;
  }
  function releaseRetiredRequest(request) {
    if (!request || !(request.retired || request.aborted) || !(request.completed || request.aborted) || hasLiveBufferReference(request)) return;
    if (requests.get(request.id) === request) requests.delete(request.id);
    request.body = undefined;
  }
  function cancelAttachWaiters(predicate) {
    for (const waiter of attachWaiters) if (predicate(waiter)) { clearTimeout(waiter.timer); attachWaiters.delete(waiter); }
  }
  function destroySource(id) {
    const source = sources.get(id); if (!source) return;
    sources.delete(id); cancelAttachWaiters(waiter => waiter.source === source);
    for (const player of players.values()) player.__destroySource && player.__destroySource(id);
    const referenced = new Set();
    for (const bid of source.buffers) {
      const buffer = buffers.get(bid); if (!buffer || buffer.source !== id) continue;
      for (const part of buffer.parts) if (part.req) referenced.add(part.req);
      buffer.parts.length = 0; buffers.delete(bid);
    }
    source.buffers.length = 0;
    for (const request of referenced) releaseRetiredRequest(request);
  }

  function retryNet(r, e) {
    if (r.aborted || Date.now() - r.t00 > 180000) return false;
    r.failed = true; const att = (r.att = (r.att || 0) + 1);
    mlog('req.retry', r.id, att, (e && e.code) || e.message);
    try { r.http && r.http.destroy(); } catch {}
    setTimeout(() => { if (r.aborted) return; r.failed = false; startRequest(r); }, 2000);
    return true;
  }
  function startRequest(r) {
    if (r.aborted) return;
    if (!r.t00) r.t00 = Date.now();
    const u = new URL(r.url); const lib = u.protocol === 'https:' ? https : http;
    const headers = {}; if (r.end >= 0) headers.Range = `bytes=${r.start}-${r.end}`; else if (r.start > 0) headers.Range = `bytes=${r.start}-`;
    const t0 = mono();
    mr.emit('onloadstart', { requestId: r.id, timestamp: t0 });
    const req = lib.get(r.url, { headers, agent: agent[u.protocol] }, res => {
      if (r.aborted) { res.destroy(); return; }
      if (res.statusCode >= 400) { res.resume(); mlog('req.http', r.id, res.statusCode); mr.emit('onerror', { requestId: r.id, timestamp: mono(), errorcode: ase(res.statusCode >= 500 ? 'AS_HTTP_RESPONSE_5XX' : 'AS_HTTP_RESPONSE_4XX'), httpcode: res.statusCode }); return; }
      const hdrs = Object.entries(res.headers).map(([k, v]) => k + ': ' + v);
      mr.emit('onfirstbyte', { requestId: r.id, timestamp: mono(), start: t0, headers: hdrs, connect: 0 });
      const chunks = []; let n = 0;
      res.on('data', d => { chunks.push(d); n += d.length; });
      res.on('end', () => {
        if (r.aborted) return;
        const body = Buffer.concat(chunks); r.body = body;
        const ts = mono();
        mr.emit('onprogress', { progress: [{ requestId: r.id, timestamp: ts, bytes: body.length, rt: [] }] });
        mr.emit('onchunkfirstbyte', { requestId: r.id, timestamp: ts, chunkId: 0 });
        const ab = r.responseType === 0 ? require('./webcrypto.cjs').u8(body).buffer : undefined;
        mr.emit('onchunkcomplete', { requestId: r.id, timestamp: ts, chunkId: 0, chunkSize: body.length, data: ab });
        mr.emit('oncomplete', { requestId: r.id, timestamp: ts, data: ab });
        r.completed = true; releaseRetiredRequest(r);
        mlog('req.done', r.id, 'track', r.track, 'bytes', body.length);
      });
      res.on('error', e => { if (r.aborted || r.failed) return; if (retryNet(r, e)) return; r.failed = true; mlog('req.error', r.id, 'recv', e.message); mr.emit('onerror', { requestId: r.id, timestamp: mono(), errorcode: ase('AS_CONNECTION_RESET_WHILE_RECEIVING'), httpcode: 0 }); });
    });
    req.setTimeout(15000, () => { req.destroy(Object.assign(new Error('stall (sem dados por 15 s)'), { code: 'ETIMEDOUT' })); });   // rede que morre no meio do download: sem isto a requisicao fica pendurada para sempre e o ASE nunca retenta
    req.on('error', e => { if (r.aborted || r.failed) return; if (retryNet(r, e)) return; r.failed = true; mlog('req.error', r.id, e.code || '', e.message); mr.emit('onerror', { requestId: r.id, timestamp: mono(), errorcode: ase(aseOf(e && e.code)), httpcode: 0 }); });
    r.http = req;
  }

  function dump(bufferId, kind, data) {
    if (!DUMP) return;
    const b = buffers.get(bufferId); const f = path.join(DUMP, `buf${bufferId}_${b ? b.type : 'x'}.bin`);
    fs.appendFileSync(f, Buffer.from(data)); fs.appendFileSync(path.join(DUMP, 'index.txt'), `${bufferId} ${kind} ${data.byteLength || data.length}\n`);
  }

  const base = {
    synchronousTrackCreate: true,
    addDownloadTracks(c) { return { success: true, trackids: (c || []).map(cfg => { const id = ++tid; tracks.set(id, cfg); return id; }) }; },
    removeDownloadTracks(ids) { const removed = new Set(ids || []); for (const id of removed) tracks.delete(id); for (const request of requests.values()) if (removed.has(request.track)) { request.retired = true; releaseRetiredRequest(request); } return { success: true }; },
    reconfigureDownloadTrack(id, cfg, cb) { cb && setImmediate(() => cb({ success: true })); },
    createRequest(id, track, url, start, end, responseType) {
      const r = { id, track, url, start: start || 0, end: end === undefined ? -1 : end, responseType, appended: false }; requests.set(id, r);
      setImmediate(() => startRequest(r)); return { success: true };
    },
    swapRequestURL(id, url) { const r = requests.get(id); if (r) r.url = url; return { success: true }; },
    abortRequest(id) { const r = requests.get(id); if (r) { r.aborted = true; cancelAttachWaiters(waiter => waiter.request === r); try { r.http && r.http.destroy(); } catch {} releaseRetiredRequest(r); } return { success: true }; },
    createMediaSource(_, x) { const id = ++srcId; sources.set(id, { id, buffers: [], player: x }); mlog('createMediaSource', id, x); return { success: true, sourceid: id }; },
    destroyMediaSource(id) { destroySource(id); return { success: true }; },
    createSourceBuffers(sid, types) {
      if (!sources.has(sid)) return { success: false, bufferids: [] };
      const ids = (types || []).map(t => { const id = ++bufId; buffers.set(id, { id, source: sid, type: t === 0 ? 'audio' : 'video', parts: [], eos: false }); const s = sources.get(sid); s && s.buffers.push(id); return id; });
      mlog('createSourceBuffers', sid, types, ids); return { success: true, bufferids: ids };
    },
    attachDataToSourceBuffer(data, sid, bid, flag) { const b = buffers.get(bid); if (!b || !sources.has(b.source)) return { success: false }; if (b) { b.parts.push({ kind: 'data', data: Buffer.from(data), off: b.tsOffset }); dump(bid, 'data', data); }
      mlog('attachData', bid, data && data.byteLength, 'flag', flag); ctx.onAppend && ctx.onAppend(bid); return { success: true }; },
    attachRequestToSourceBuffer(rid, bid, flag, sid) { const r = requests.get(rid), b = buffers.get(bid);
      mlog('attachRequest', rid, '->buf', bid, 'flag', flag, 'have', r && r.body && r.body.length);
      const source = b && sources.get(b.source); if (!r || r.aborted || !b || !source) return { success: false };
      const part = { kind: 'req', req: r, off: b.tsOffset }, waiter = { source, buffer: b, request: r, timer: null };
      r.appended = true; b.parts.push(part); attachWaiters.add(waiter);
      const go = () => {
        waiter.timer = null;
        if (!attachWaiters.has(waiter)) return;
        if (r.aborted || sources.get(b.source) !== source || buffers.get(bid) !== b || !b.parts.includes(part)) { attachWaiters.delete(waiter); return; }
        if (r.body) { attachWaiters.delete(waiter); dump(bid, 'req' + rid, r.body); ctx.onAppend && ctx.onAppend(bid); }
        else waiter.timer = setTimeout(go, 20);
      }; go();
      return { success: true }; },
    endOfStream(bid) { const b = buffers.get(bid); if (b) b.eos = true; mlog('endOfStream', bid); return { success: true }; },
    sourceBufferSetTimestampOffset(sid, bid, off, ts) { const b = buffers.get(bid); if (b) b.tsOffset = [off, ts]; mlog('tsOffset', bid, off, ts); return { success: true }; },
    getMediaSourceBufferTimeRange(sid, cb) {
      setImmediate(() => {
        const source = sources.get(sid), player = source && [...players.values()].find(item => item.path === source.player);
        cb(sourceTimeRange(source, buffers, player && player.__curPts));
      });
    },
    mediaBufferPoolStatus() { return bufferBudget.status(); },
    mediaBufferPoolSizeLimit() { return STREAMING_POOL_BYTES; },
    setMediaBufferPoolSizeLimit(videoBytes, audioBytes) { return bufferBudget.set(videoBytes, audioBytes); },

    stats: { update() {}, audioSkipback: 0, audioForward: 0, videoSkipback: 0, videoForward: 0 },
    attachMediaSource(path_, sid, cb) { cb && setImmediate(cb); return { success: true }; },
    _tracks: tracks, _requests: requests, _sources: sources, _buffers: buffers,
  };
  mr = logProxy('mediarequest', base);

  const cp = require('child_process');
  const ST = { CLOSED: 0, OPENING: 1, STOPPED: 2, PLAYING: 3, PAUSED: 4, BACKGROUNDED: 5 };
  const FRAME_DIR = require('../core/paths.cjs').requireFrameDirectory();

  function mp4Size(buf) {
    const find = (b, type, from, to) => { let o = from; while (o + 8 <= to) { const sz = b.readUInt32BE(o); const t = b.toString('latin1', o + 4, o + 8); if (sz < 8) return null; if (t === type) return { start: o + 8, end: Math.min(o + sz, to) }; o += sz; } return null; };
    const moov = find(buf, 'moov', 0, buf.length); if (!moov) return null;
    let o = moov.start; while (o + 8 <= moov.end) { const sz = buf.readUInt32BE(o); const t = buf.toString('latin1', o + 4, o + 8); if (sz < 8) break;
      if (t === 'trak') { const tk = find(buf, 'tkhd', o + 8, o + sz); if (tk) { const w = buf.readUInt32BE(tk.end - 8) / 65536, h = buf.readUInt32BE(tk.end - 4) / 65536; if (w > 0 && h > 0) return { w: Math.round(w), h: Math.round(h) }; } }
      o += sz; }
    return null;
  }
  function makePlayer(index) {
    const base = Object.assign({ index, path: '/mediasourceplayer/' + index, state: ST.CLOSED }, ST);
    const p = logProxy('player' + index, base);
    let holdInitial = false, holdOn = false, stopAt = 0, holdTimer = null, holdGraceUntil = 0, holdSince = 0; let pauseKeep = null; let rebase = false; let startPts = 0, openArgs = null, pipe = null, paused = false, ticker = null, openTimer = null;
    const setState = (s) => { base.state = s; perf.state(['closed', 'opening', 'stopped', 'playing', 'paused', 'backgrounded'][s]); base.emit('statechanged', { type: 'statechanged', state: s, time: mono() }); };
    const mySource = () => { let best = null; for (const sc of sources.values()) if (sc.player === base.path && (!best || sc.id > best.id)) best = sc; return best; };
    const frameFile = FRAME_DIR + '/gibbon_video_' + index + '.rgba';
    const clearFrame = () => { try { fs.renameSync(frameFile, frameFile + '.last'); } catch {} };   // o ultimo quadro fica p/ o fade de saida
    const killPipe = () => { quality.flush(); perf.releaseHold(); clearInterval(pauseKeep); clearInterval(holdTimer); holdTimer = null; holdOn = false; stopAt = 0; try { prReset(); } catch {} clearFrame(); if (pipe) { pipe.dead = true; for (const c of pipe.chains) c.kill(); pipe = null; } };
    const isInit = (d) => d.length > 8 && d.toString('latin1', 4, 8) === 'ftyp' && d.indexOf('moov') > 0;
    const fps = () => (openArgs && openArgs.videoAttributes && openArgs.videoAttributes.frameRateValue) ? openArgs.videoAttributes.frameRateValue / (openArgs.videoAttributes.frameRateScale || 1) : 24;

    const pr = { q: [], clock0: null, first: 0, timer: null, src: null, srcs: new Set(), pausedAt: 0, nextPts: undefined, st: { in: 0, shown: 0, drop: 0, reanchor: 0, lagMax: 0, t0: Date.now() } };
    const quality = qualityTelemetry(process.env.NETFLIX_TV_RUNTIME_DIR, index);
    const perf = mediaPerformance(process.env.NETFLIX_TV_RUNTIME_DIR, index);
    const reportDecoder = decoderTelemetry(process.env.NETFLIX_TV_RUNTIME_DIR, index);
    const reportDecodeFailure = decodeFailureReporter(process.env.NETFLIX_TV_RUNTIME_DIR, index);
    const reportPipelineFailure = mediaFailureReporter(process.env.NETFLIX_TV_RUNTIME_DIR, index);
    const reportDecryptFailure = cdmDecryptFailureReporter(process.env.NETFLIX_TV_RUNTIME_DIR, index);
    const reportInitFailure = cdmInitFailureReporter(process.env.NETFLIX_TV_RUNTIME_DIR, index);
    const directI420 = process.env.NETFLIX_TV_FRAME_FORMAT === 'i420';
    const requestedDecoder = process.env.NETFLIX_TV_VIDEO_DECODER === 'nvdec' ? 'nvdec' : 'software';
    if (process.env.MEDIALOG) setInterval(() => { const q = pr.st; if (q.in) { const sec = (Date.now() - q.t0) / 1000; mlog('vid-stats', 'dec_fps=' + (q.in / sec).toFixed(1), 'show_fps=' + (q.shown / sec).toFixed(1), 'drop=' + q.drop, 'reanc=' + q.reanchor, 'lagMax=' + Math.round(q.lagMax) + 'ms', 'fila=' + pr.q.length); pr.st = { in: 0, shown: 0, drop: 0, reanchor: 0, lagMax: 0, t0: Date.now() }; } }, 2000).unref();
    const prReset = () => { pr.lastSess = undefined; pr.lastPts = undefined; clearTimeout(pr.timer); pr.timer = null; for (const f of pr.q) f.rel && f.rel(f.frame); pr.q.length = 0; pr.clock0 = null; pr.src = null; pr.srcs.clear(); pr.nextPts = undefined; };
    function prRun() {
      if (pr.timer || paused || holdOn) return;
      while (pr.q.length) {
        const f = pr.q[0], now = Date.now();
        if (pr.clock0 === null) { pr.clock0 = now + 60; pr.first = f.pts; pr.lastPts = undefined; }
        if (pr.lastPts !== undefined && Math.abs(f.pts - pr.lastPts) > 1.5) { mlog('pts-salto', 'ultimo=' + pr.lastPts.toFixed(2), 'novo=' + f.pts.toFixed(2), 'first=' + pr.first.toFixed(2), 'atraso=' + Math.round(now - (pr.clock0 + (f.pts - pr.first) * 1000)) + 'ms'); pr.clock0 = now + 60 - (f.pts - pr.first) * 1000; pr.lastSaltoAt = now; }
        pr.lastPts = f.pts;
        const due = pr.clock0 + (f.pts - pr.first) * 1000;
        if (now - due > pr.st.lagMax) pr.st.lagMax = now - due;
        if (now > due + 1500) { pr.st.reanchor++; perf.count('reanchors'); pr.clock0 = now + 60 - (f.pts - pr.first) * 1000; continue; }   // parada longa (rede/decode): reancora
        if (now > due + 90 && pr.q.length > 1) { pr.st.drop++; quality.dropped(); perf.count('droppedFrames'); perf.timing('lateFrameMs', now - due); pr.q.shift(); f.rel && f.rel(f.frame); continue; }                       // atrasado e ha quadro mais novo: pula
        if (now >= due - 4) { pr.st.shown++; perf.timing('lateFrameMs', Math.max(0, now - due)); if (typeof f.sess === 'number' && isFinite(f.sess)) pr.lastSess = f.sess; pr.lastShownAt = now; pr.q.shift(); f.st.onFrame(f.sz, f.frame, Math.round((f.pts - pr.first) * 1000), f.pts, f.sess); f.rel && f.rel(f.frame); continue; }
        pr.timer = setTimeout(() => { pr.timer = null; prRun(); }, Math.max(1, due - now)); break;
      }
      if (pr.q.length < 3) for (const sr of pr.srcs) { try { sr.stdout.resume(); } catch {} }
    }
    function prEnqueue(st, sz, frame, pts, src, rel, sess) { if (!pipe || pipe.st !== st) { rel && rel(frame); return; } pr.st.in++; quality.decoded(sz); perf.count('decodedFrames'); pr.src = src; pr.srcs.add(src); pr.q.push({ st, sz, frame, pts, sess, rel }); perf.gauge('presentationQueueFrames', pr.q.length); if (pr.q.length >= 6) { try { src.stdout.pause(); } catch {} } prRun(); }


    function makeChain(b, kind, st) {
      const segs = []; let cursor = 0, cur = null, si = 0, proc = null, fed = 0, dead = false, done = false, waitDrain = false, directPending = 0, directScheduled = false, advancing = false;
      const c = { kind, kill() { dead = true; if (proc) { try { proc.kill('SIGKILL'); } catch {} } for (const sg of segs) if (sg.direct) sg.chunks.length = 0; }, signal(sg) { if (proc) try { proc.kill(sg); } catch {} }, get done() { return done; }, eos() { return !!b.eos; } };
      const scheduleDirect = () => { if (!dead && !directScheduled) { directScheduled = true; setImmediate(() => { directScheduled = false; advance(); }); } };
      const directSource = { stdout: { pause() {}, resume: scheduleDirect } };
      function failChain(code, sg = segs[si]) {
        if (dead || !pipe || pipe.st !== st) return;
        const raw = sg && sg.raw;
        reportDecoder({ decoderPath: raw ? (sg.direct ? 'CDM_I420_GPU' : 'CDM_FFMPEG_RGBA') : 'FFMPEG_SOFTWARE', requestedDecoder, actualDecoder: 'unknown', frameFormat: sg && sg.direct ? 'i420' : 'rgba', fallback: sg && sg.decoderFallback, status: 'failed', failureCode: code });
        c.kill(); st.onFailure(code);
      }
      function enqueueVideo(sg, size, frame, source, release) {
        if (sg.t0 === undefined) sg.t0 = pr.nextPts !== undefined ? pr.nextPts : 0;
        const fp = sg.fps || fps(), number = sg.fn || 0, pts = sg.t0 + number / fp;
        sg.fn = number + 1; pr.nextPts = pts + 1 / fp;
        let sess;
        if (sg.fmap && sg.fmap.length) {
          if (sg.fk === undefined) sg.fk = 0;
          while (sg.fk + 1 < sg.fmap.length && sg.fmap[sg.fk + 1].start <= number) sg.fk++;
          const fm = sg.fmap[sg.fk]; sess = fm.sess0 + (number - fm.start) / fp;
        }
        prEnqueue(st, size, frame, pts, source, release, sess);
      }
      function audioGate(sg) {
        const now = Date.now(); sg.gateT0 = sg.gateT0 || now;
        if (holdOn) return false;
        if (pr.clock0 === null || !pipe || paused) return true;
        if (now - sg.gateT0 > 2500) return true;
        if (sg.sessStart === undefined) return now - sg.gateT0 > 600;
        const d = sg.sessStart - base.__curPts / 1000;
        if (Math.abs(d) > 5) return (pr.lastSaltoAt || 0) >= sg.readyAt - 3000;
        return d <= 0.25;
      }
      function spawnSeg() {
        const sg = segs[si];
        if (kind === 'audio' && !audioGate(sg)) { setTimeout(() => { if (!dead && !proc) advance(); }, 40); return false; }

        const RE = kind === 'video' ? [] : ['-re'];   // video: o ritmo vem do apresentador (relogio de parede); so o audio usa -re (pulse em tempo real)
        const plan = kind === 'video' ? ffmpegVideoPlan({ raw: sg.raw, init: sg.chunks[0], requestedDecoder, fallback: sg.decoderFallback, loglevel: process.env.FFLOGLEVEL || 'error', frameRate: fps() }) : null;
        const args = plan ? plan.args : ['-hide_banner', '-loglevel', 'error', ...RE, '-f', 'mp4', '-i', 'pipe:0'];
        let sz = null;
        if (kind === 'video') { sz = sg.raw || mp4Size(sg.chunks[0]); if (!sz) { sg.skip = true; return false; } try { frameLayout(sz.w, sz.h, 'rgba'); } catch { sg.skip = true; return false; } }
        else args.push('-vn', '-ac', '2', '-ar', '48000', '-f', 'pulse', '-name', 'Netflix', '-stream_name', 'Netflix', '-buffer_duration', '100', 'Netflix');
        mlog('ffmpeg', kind, 'seg', si, sz);
        const spawnedAt = perf.now(); if (kind === 'video') perf.count('decoderStarts');
        proc = cp.spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] }); if ((holdOn && kind === 'audio') || paused) { try { proc.kill('SIGSTOP'); } catch {} } waitDrain = false; fed = sg.resumeFed || 0; sg.resumeFed = 0; const base = fed; let outN = 0;
        const me = proc; CHILDREN.add(me); me.on('exit', () => CHILDREN.delete(me));
        let firstOutputTimer = null, stderrTail = '', inputBytes = 0, inputSampleCount = 0, inputMediaBytes = 0, previousOutputAt = null;
        me.__recordInput = data => { if (Buffer.isBuffer(data)) { inputBytes += data.length; if (!sg.raw) { const facts = mp4MediaFacts(data); inputSampleCount += facts.sampleCount; inputMediaBytes += facts.mediaBytes; } } };
        if (plan && plan.nvdec) { firstOutputTimer = setTimeout(() => { if (!outN && proc === me && !dead) { sg.nvdecTimedOut = true; try { me.kill('SIGKILL'); } catch {} } }, 12000); firstOutputTimer.unref(); }
        me.stderr.on('data', d => { stderrTail = (stderrTail + String(d).slice(-8192)).slice(-8192); });
        me.stdin.on('error', (e) => { mlog('ffmpeg stdin erro', kind, si, e && e.code, e && e.message, 'pendente=' + me.stdin.writableLength); }); me.stdin.on('close', () => { mlog('ffmpeg stdin fechou', kind, si, 'destruido=' + me.stdin.destroyed, 'pendente=' + me.stdin.writableLength, 'fed=' + fed); });
        if (kind === 'video') {
          const fsz = sz.w * sz.h * 4; let off = 0; const pool = []; let cur = Buffer.allocUnsafe(fsz);
          const rel = (b) => { if (b.length === fsz && pool.length < 4) pool.push(b); };   // buffers de quadro reutilizados (sem alocar 8MB por quadro = sem GC pesado)
          me.stdout.on('data', d => { if (dead || proc !== me) return; let o = 0;
            while (o < d.length) { const n = Math.min(fsz - off, d.length - o); d.copy(cur, off, o, o + n); off += n; o += n;
              if (off === fsz) { const outputAt = perf.now(); if (previousOutputAt !== null) perf.timing('ffmpegOutputGapMs', outputAt - previousOutputAt); previousOutputAt = outputAt; outN++; if (outN === 1) { perf.timing('ffmpegFirstFrameMs', outputAt - spawnedAt); clearTimeout(firstOutputTimer); reportDecoder({ decoderPath: sg.raw ? 'CDM_FFMPEG_RGBA' : plan.nvdec ? 'FFMPEG_NVDEC' : 'FFMPEG_SOFTWARE', requestedDecoder, actualDecoder: sg.raw ? 'cdm' : plan.nvdec ? 'nvdec' : 'software', frameFormat: 'rgba', fallback: sg.decoderFallback }); } if (sg.raw) sg.chunks[base + outN - 1] = null; enqueueVideo(sg, sz, cur, me, rel); cur = pool.pop() || Buffer.allocUnsafe(fsz); off = 0; } } });
        }
        let finished = false;
        const exited = (code, sig) => { if (finished) return; finished = true; clearTimeout(firstOutputTimer); CHILDREN.delete(me); mlog('ffmpeg exit', kind, si, code, sig || '', 'closed=' + !!sg.closed, 'fed=' + fed + '/' + sg.chunks.length); if (proc !== me) return; proc = null;
          if (kind === 'video' && code !== 0 && !dead) reportDecodeFailure({ init: sg.init, fragments: sg.raw ? [] : sg.chunks.filter(Buffer.isBuffer), originalSampleDescriptions: [...(sg.originalDescriptions || [])], stderr: stderrTail, nvdec: plan.nvdec, fallback: sg.decoderFallback, exitCode: code, signal: sig, completeFrames: outN, inputBytes, inputComplete: sg.closed && fed >= sg.chunks.length, inputSampleCount, inputMediaBytes });
          if (plan && plan.nvdec && !outN && !dead && !sg.decoderFallback) { sg.decoderFallback = true; fed = 0; sg.resumeFed = 0; reportDecoder({ decoderPath: 'FFMPEG_SOFTWARE', requestedDecoder, actualDecoder: 'unknown', frameFormat: 'rgba', fallback: true, status: 'starting' }); advance(); return; }
          // Preview streams may legitimately end with just their initialization segment.
          // A decoder error is fatal only after actual frame samples reached this decoder.
          if (kind === 'video' && !outN && code !== 0 && !dead && (sg.raw ? inputBytes > 0 : inputSampleCount > 0 && inputMediaBytes > 0)) { failChain('FFMPEG_DECODE_FAILED', sg); return; }

          if (kind === 'video' && sg.raw && !sg.closed && !dead && (sg.respawns = (sg.respawns || 0) + 1) <= 20) { sg.resumeFed = base + outN; mlog('ffmpeg video: saida precoce, retomando o segmento', si, 'respawn', sg.respawns, 'quadros reenviados', fed - (base + outN)); advance(); return; }
          si++; if (!dead) advance(); };
        me.on('exit', exited); me.on('error', () => exited(-1, 'spawn-error'));
        return true;
      }
      function advance() {
        if (dead || advancing) return;
        advancing = true;
        try {
        if (!proc) {
          while (si < segs.length && !proc) {
            const sg = segs[si];
            if (sg.direct) {
              while (fed < sg.chunks.length && pr.q.length < 6) {
                const item = sg.chunks[fed]; sg.chunks[fed++] = null; directPending++;
                if (!sg.announced) { sg.announced = true; reportDecoder({ decoderPath: 'CDM_I420_GPU', requestedDecoder, actualDecoder: 'cdm', frameFormat: 'i420' }); }
                enqueueVideo(sg, { w: item.w, h: item.h, format: 'i420' }, item.frame, directSource, () => { directPending--; scheduleDirect(); });
              }
              if (sg.closed && fed >= sg.chunks.length) { si++; fed = 0; continue; }
              return;
            }
            if (sg.skip || !spawnSeg()) { if (sg.skip) si++; else break; }
          }
        }
        if (proc) { const sg = segs[si]; const cap = (kind === 'video' && sg.raw) ? 4 * Math.ceil(sg.raw.w * sg.raw.h * 3 / 2) : Infinity;
          while (fed < sg.chunks.length) {
            if (proc.stdin.writableLength >= cap) { if (!waitDrain) { waitDrain = true; const p = proc; p.stdin.once('drain', () => { waitDrain = false; if (proc === p) advance(); }); } break; }
            try { const chunk = sg.chunks[fed]; proc.stdin.write(chunk); proc.__recordInput && proc.__recordInput(chunk); } catch {} fed++;
          } if (sg.closed && fed >= sg.chunks.length) { try { proc.stdin.end(); } catch {} } }
        else if (si >= segs.length && segs.length && segs[segs.length - 1].closed && !directPending) { if (!done) { done = true; st.onDone(kind); } }
        } finally { advancing = false; }
      }

      const trackKey = 'p' + index + '-b' + b.id; let busy = false, again = false;
      let decryptFragmentOrdinal = 0, encryptedInitOrdinal = 0;
      const cdmb = () => require('./cdmbridge.cjs');
      c.pump = async () => {
        if (dead) return; if (busy) { again = true; return; } busy = true;
        let phase = 'SOURCE_READ';
        try {
          do {
            again = false;
            while (cursor < b.parts.length && !dead) {
              phase = 'SOURCE_READ';
              const part = b.parts[cursor]; const data = part.kind === 'data' ? part.data : part.req.body; if (!data) break; cursor++;
              if (isInit(data)) {
                phase = 'INITIALIZATION';
                if (cur && data.equals(cur)) continue; cur = data; if (segs.length) segs[segs.length - 1].closed = true;
                const enc = data.indexOf('encv') > 0 || data.indexOf('enca') > 0; let d = data;
                mlog('init buf', b.id, b.type, 'bytes', data.length, 'enc', enc, ['encv','enca','avc1','avc3','hvc1','mp4a','ec-3','sinf','pssh','tenc','senc'].filter(x => data.indexOf(x) > 0).join(','));
                let raw = null;
                if (enc) { const initOrdinal = ++encryptedInitOrdinal; const r = await cdmb().call(cdmb().OP.SET_INIT, [trackKey, data]); if (r.status === 0) { d = r.rets[0]; const dim = r.rets[2] ? String(r.rets[2]) : ''; if (kind === 'video' && dim) { const m = dim.split('x'); raw = { w: +m[0], h: +m[1] }; } } else { reportInitFailure(r.rets && r.rets[0], { trackKind: kind, playerIndex: index, initOrdinal, ipcStatus: r.status }); mlog('SET_INIT falhou', String(r.rets[0])); } }
                if (kind === 'video') { (globalThis.__vidProt = globalThis.__vidProt || {})[index] = !!raw; }   // protegido <=> o CDM decodificou (cada init novo decide; open/swim nao zeram)   // reproducao de titulo (DRM): o video fica inteiro (com barras), so o billboard recorta a faixa preta do topo
                if (dead) break;
                if (raw) frameLayout(raw.w, raw.h, directI420 ? 'i420' : 'rgba');
                segs.push({ chunks: raw ? [] : [d], closed: false, enc, raw, init: d, sampleDescriptionCount: mp4VideoMetadata(d).sampleDescriptionCount || 1, direct: !!raw && directI420, ts: mdhdTimescale(data) });
              } else if (segs.length) {
                phase = 'FRAGMENT_METADATA';
                const sg = segs[segs.length - 1]; let d = data; if (kind === 'video' && sg.t0 === undefined) { const t = tfdtSec(data, sg.ts); if (t !== undefined) { sg.t0 = t; const ff = segFps(data, sg.ts); if (ff > 5 && ff < 125) sg.fps = ff; mlog('stream-fps', 'real=' + ff.toFixed(3), 'declarado=' + fps().toFixed(3), 'ts=' + sg.ts, 't0=' + sg.t0.toFixed(2)); } }
                if (kind === 'video') { sg.originalDescriptions = sg.originalDescriptions || new Set(); for (const value of fragmentSampleDescriptions(data)) if (sg.originalDescriptions.size < 32) sg.originalDescriptions.add(value); }
                if (kind === 'audio' && sg.sessStart === undefined && sg.ts) {
                  const fa = fragInfo(data), offA = (part.off && part.off[1]) ? part.off[0] / part.off[1] : 0;
                  if (fa.tfdt != null) { sg.sessStart = fa.tfdt / sg.ts + offA; sg.readyAt = Date.now(); if (process.env.MEDIALOG) mlog('audio-sessao', 'inicio=' + sg.sessStart.toFixed(2), 'ts=' + sg.ts); }
                }
                if (kind === 'video') {
                  const f2 = fragInfo(data), tf = (f2.tfdt != null && sg.ts) ? f2.tfdt / sg.ts : undefined, offS = (part.off && part.off[1]) ? part.off[0] / part.off[1] : 0;
                  const pm = (sg.fmap || (sg.fmap = [])).slice(-1)[0], fpsx = sg.fps || fps();
                  const sess0 = tf !== undefined ? tf + offS : (pm ? pm.sess0 + (sg.fmapN - pm.start) / fpsx : offS);
                  sg.fmap.push({ start: sg.fmapN || 0, sess0 }); sg.fmapN = (sg.fmapN || 0) + f2.samples;
                  if (process.env.MEDIALOG) mlog('frag-sessao', 'tfdt=' + (tf !== undefined ? tf.toFixed(2) : '?'), 'off=' + offS.toFixed(2), 'sessao=' + sess0.toFixed(2), 'amostras=' + f2.samples);
                }
                { const fz = fragInfo(data), offz = (part.off && part.off[1]) ? part.off[0] / part.off[1] : 0;   // nivel de buffer: inicio/fim (tempo de sessao) do que ja foi anexado nesta cadeia
                  if (fz.tfdt != null && sg.ts && fz.samples) { const st0 = fz.tfdt / sg.ts + offz, du = kind === 'video' ? fz.samples / (sg.fps || fps()) : (fz.samples * 1024) / sg.ts;
                    if (c.sessStart0 === undefined) c.sessStart0 = st0; c.sessEnd = Math.max(c.sessEnd || 0, st0 + du); } }
                if (sg.raw) {

                  const seg0 = fixSdi(data, sg.sampleDescriptionCount); let from = 0, first = true; let gotN = 0; const fi = process.env.MEDIALOG ? fragInfo(data) : null;
                  for (;;) {
                    if (dead) break;
                    // Refill an empty direct queue in one batch instead of requesting
                    // one frame each time the four-frame queue falls from four to three.
                    while (!dead && (sg === segs[si] ? sg.chunks.length - fed : sg.chunks.length) >= (sg.direct ? 1 : 13)) await new Promise(r => setTimeout(r, 40));
                    if (dead) break;
                    const queued = sg === segs[si] ? sg.chunks.length - fed : sg.chunks.length;
                    perf.gauge('pendingRawFrames', queued);
                    const batch = sg.direct ? Math.min(4, Math.floor(MAX_PAYLOAD_BYTES / (frameLayout(sg.raw.w, sg.raw.h, 'i420').bytes + 8))) : 12;
                    const batchStartedAt = perf.now();
                    phase = 'CDM_REQUEST';
                    const r = await cdmb().call(cdmb().OP.VDEC_SEG, [trackKey, first ? seg0 : Buffer.alloc(0), String(from), String(batch)]); first = false;
                    if (dead) break;
                    perf.count('cdmBatches'); perf.timing('cdmBatchMs', perf.now() - batchStartedAt);
                    if (r.status !== 0) { failChain('CDM_DECODE_FAILED', sg); break; }
                    const fr = r.rets[0]; let o = 0;
                    phase = 'CDM_FRAME_PARSE';
                    if (sg.direct) { const decoded = cdmI420Frames(fr, batch); sg.chunks.push(...decoded); gotN += decoded.length; perf.count('nativeDecodedFrames', decoded.length); }
                    else { let nativeCount = 0; while (o + 8 <= fr.length) { const w = fr.readUInt32BE(o), h = fr.readUInt32BE(o + 4), n = w * h + 2 * (((w + 1) >> 1) * ((h + 1) >> 1)); if (o + 8 + n > fr.length) break; sg.chunks.push(fr.subarray(o + 8, o + 8 + n)); o += 8 + n; gotN++; nativeCount++; } perf.count('nativeDecodedFrames', nativeCount); }
                    phase = 'PRESENTATION_ENQUEUE'; advance();
                    const nt = String(r.rets[1]).split(','); from = +nt[0];
                    if (nt[1] !== '-1') break;
                  }
                  if (fi) mlog('vdec-frag', 'samples=' + fi.samples, 'frames=' + gotN, 'tfdt=' + fi.tfdt, 'ts=' + sg.ts, 'dur=' + (fi.samples / (sg.fps || fps())).toFixed(3) + 's', 'perdidos=' + (fi.samples - gotN));
                } else {
                  phase = 'SOURCE_ENQUEUE';
                  if (sg.enc) { const fragmentOrdinal = ++decryptFragmentOrdinal; const r = await cdmb().call(cdmb().OP.DECRYPT, [trackKey, data]); if (dead) break; if (r.status === 0) d = r.rets[0]; else { reportDecryptFailure(r.rets && r.rets[0], { trackKind: kind, playerIndex: index, fragmentOrdinal }); failChain('CDM_DECRYPT_FAILED', sg); break; } }
                  sg.chunks.push(fixSdi(d, sg.sampleDescriptionCount));
                }
              }
              phase = 'PIPE_ADVANCE'; advance();
            }
            if (b.eos && cursor >= b.parts.length && segs.length) segs[segs.length - 1].closed = true;
            advance();
          } while (again && !dead);
        } catch (error) { if (!dead) { reportPipelineFailure(error, phase); failChain('VIDEO_PIPELINE_FAILED'); } }
        finally { busy = false; }
      };
      return c;
    }
    const feed = () => { if (pipe) for (const c of pipe.chains) c.pump().catch(e => mlog('pump erro', e && e.message)); };


    function resumeIfRunnable() {
      if (paused || holdOn) return;
      if (pr.clock0 !== null && stopAt) pr.clock0 += Date.now() - stopAt;
      stopAt = 0; if (pipe) pipe.chains.forEach(c => c.signal('SIGCONT')); prRun();
    }
    function holdBegin(reason, announce) {
      if (holdOn) return; holdOn = true; holdSince = Date.now(); if (!stopAt) stopAt = holdSince; clearTimeout(pr.timer); pr.timer = null;
      perf.hold(reason === 'inicio' ? 'INITIAL_BUFFER' : reason.startsWith('video sem quadros') ? 'VIDEO_STARVED' : reason.startsWith('audio sem dados') ? 'AUDIO_STARVED' : 'OTHER');
      if (pipe) pipe.chains.forEach(c => { if (c.kind === 'audio') c.signal('SIGSTOP'); });
      mlog('hold', reason); if (announce) base.emit('underflow', { type: 'underflow', time: mono(), media: 0 });
    }
    function holdEnd(reason) { if (!holdOn) return; holdOn = false; perf.releaseHold(); holdGraceUntil = Date.now() + 2000; pr.lastShownAt = Date.now(); mlog('hold fim', reason, 'parado=' + (Date.now() - holdSince) + 'ms'); resumeIfRunnable(); }
    function scanAvail(b) {   // fragmentos anexados ao buffer MSE (tempo de sessao); independe do ritmo da decodificacao
      if (!b) return; b.sc = b.sc || 0;
      for (; b.sc < b.parts.length; b.sc++) {
        const part = b.parts[b.sc], data = part.kind === 'data' ? part.data : (part.req && part.req.body); if (!data) break;
        if (isInit(data)) { b.ts2 = mdhdTimescale(data); continue; }
        if (!b.ts2) continue; const fz = fragInfo(data); if (fz.tfdt == null || !fz.samples) continue;
        const off = (part.off && part.off[1]) ? part.off[0] / part.off[1] : 0, st = fz.tfdt / b.ts2 + off, du = b.type === 'video' ? fz.samples / fps() : (fz.samples * 1024) / b.ts2;
        b.availStart = b.availStart === undefined ? st : Math.min(b.availStart, st); b.availEnd = Math.max(b.availEnd || 0, st + du);
      }
    }
    function bufferAhead() {
      if (!pipe || !pipe.bufs) return null; const { vb, ab } = pipe.bufs; scanAvail(vb); scanAvail(ab);
      if (vb.availEnd === undefined || (ab && ab.availEnd === undefined)) return { v: 0, a: 0 };
      const head = (typeof pr.lastSess === 'number') ? pr.lastSess : Math.max(vb.availStart, ab ? ab.availStart : 0);
      const lvl = (b) => b.eos ? 1e9 : b.availEnd - head;
      return { v: lvl(vb), a: ab ? lvl(ab) : 1e9, head };
    }
    function holdMonitor() {
      if (process.env.MEDIALOG && Date.now() - (globalThis.__hmT || 0) > 2000) { globalThis.__hmT = Date.now(); try { const b0 = pipe && bufferAhead(); mlog('av-nivel', JSON.stringify(b0), 'lastSess=' + pr.lastSess, 'hold=' + holdOn, 'paused=' + paused, 'estado=' + base.state, 'grace=' + (holdGraceUntil - Date.now())); } catch (e) { mlog('av-nivel erro', e && e.message); } }
      if (!pipe || paused || base.state !== ST.PLAYING) return;
      if (pipe.chains.every(c => c.done)) { if (holdOn) holdEnd('fim'); return; }
      const b = bufferAhead(); if (!b) return;
      perf.gauge('bufferVideoSeconds', b.v); perf.gauge('bufferAudioSeconds', b.a); perf.gauge('presentationQueueFrames', pr.q.length);
      if (holdOn) { if (b.v !== undefined && b.v >= (holdInitial ? 1.0 : 2.0) && b.a >= (holdInitial ? 1.0 : 1.5) && (holdInitial || pr.q.length >= 2 || Date.now() - holdSince > 3000)) { holdInitial = false; holdEnd('buffer v=' + Math.min(b.v, 99).toFixed(1) + ' a=' + Math.min(b.a, 99).toFixed(1)); } else if (Date.now() - holdSince > 60000) holdEnd('limite'); return; }
      if (typeof pr.lastSess !== 'number') return;


      const vc = pipe.chains.find(c => c.kind === 'video'), now = Date.now();
      const vStarved = vc && !vc.done && !vc.eos() && pr.q.length === 0 && pr.lastShownAt && now - pr.lastShownAt > 900;
      const aStarved = now >= holdGraceUntil && b.a < 0.15;
      if (vStarved || aStarved) holdBegin((vStarved ? 'video sem quadros' : 'audio sem dados') + ' v=' + Math.min(b.v, 99).toFixed(2) + ' a=' + Math.min(b.a, 99).toFixed(2), true);
    }
    function startPipe() {
      const src = mySource(); if (!src) return false;
      const bs = src.buffers.map(i => buffers.get(i)); const vb = bs.find(b => b.type === 'video'), ab = bs.find(b => b.type === 'audio');
      if (!vb || !vb.parts.length) return false;
      quality.reset();
      perf.reset(); perf.sourceFps(fps());
      let seq = 0, lastEmit = 0, frames = 0; const fpsv = fps();
      const st = {
        onFrame(sz, frame, relMs, absPts, sessPts) {
          if (!pipe || pipe.st !== st) return;
          if (rebase && typeof absPts === 'number' && absPts > 0) { startPts = Math.round(absPts * 1000) - (relMs || 0); rebase = false; mlog('player.rebase startPts=' + startPts); }
          seq = (seq + 1) >>> 0; if (!seq) seq = 1;
          const ioStartedAt = perf.now();
          try { writeVideoFrame(frameFile, sz, frame, seq, sz.format || 'rgba'); quality.submitted(); perf.submitted(); } catch {}
          finally { perf.timing('frameIoMs', perf.now() - ioStartedAt); }
          frames++; const posMs = (typeof sessPts === 'number' && isFinite(sessPts)) ? Math.round(sessPts * 1000) : startPts + (relMs !== undefined ? relMs : Math.round(frames * 1000 / fpsv)); base.__curPts = posMs; const now = Date.now();
          if (now - lastEmit >= 200) { lastEmit = now; if (process.env.MEDIALOG && now - (globalThis.__ptsLogT || 0) > 2000) { globalThis.__ptsLogT = now; mlog('updatepts', posMs, 'sessao=' + (typeof sessPts === 'number')); } base.emit('updatepts', { type: 'updatepts', pts: posMs, time: mono() }); }
        },
        onDone() { if (pipe && pipe.chains.every(c => c.done) && base.state === ST.PLAYING) { base.emit('endofstream', { type: 'endofstream', media: 0, time: mono() }); base.emit('endofstream', { type: 'endofstream', media: 1, time: mono() }); } },
        onFailure(code) {
          if (pipe && pipe.st === st) {
            killPipe();
            // These literal stack codes are recognized by the shipped NRDJS native player adapter and controller.
            const drm = code === 'CDM_DECRYPT_FAILED' || code === 'CDM_DECODE_FAILED';
            try { base.emit('error', { type: 'error', time: mono(), stack: [{ errorcode: drm ? 'NFErr_DRMFailed' : 'NFErr_MC_DevicePlaybackError' }], errormsg: drm ? 'Media decryption or decoding failed.' : 'Media decoding failed.' }); } catch {}
            if (base.state !== ST.CLOSED) setState(ST.STOPPED);
          }
        },
      };
      for (const bb of [vb, ab]) if (bb) { bb.sc = 0; bb.availStart = undefined; bb.availEnd = undefined; bb.ts2 = 0; }
      pipe = { st, sourceId: src.id, bufs: { vb, ab }, chains: [makeChain(vb, 'video', st)].concat(ab ? [makeChain(ab, 'audio', st)] : []) };
      holdInitial = !process.env.NOAVHOLD; holdGraceUntil = 0; clearInterval(holdTimer); if (!process.env.NOAVHOLD) { holdBegin('inicio', false); holdTimer = setInterval(() => { try { holdMonitor(); } catch (e) { mlog('hold erro', e && e.message); } }, 100); }
      feed(); return true;
    }
    ctx.onAppend = ((prev) => (bid) => { prev && prev(bid); players.forEach(pl => pl.__feed && pl.__feed()); })(ctx.onAppend);
    base.__feed = feed;
    base.__destroySource = id => { if (pipe && pipe.sourceId === id) { killPipe(); if (base.state !== ST.CLOSED) setState(ST.STOPPED); } };

    base.open = (args) => { if (process.env.OPENSTACK) console.log('[open-stack]', JSON.stringify(args).slice(0,200), '\n'+String(new Error().stack).split('\n').slice(1,60).join('\n')); openArgs = args; startPts = (args && args.pts) || 0; killPipe(); mlog('player.open', args); setState(ST.OPENING);
      clearTimeout(openTimer); openTimer = setTimeout(() => { if (base.state === ST.OPENING) { setState(ST.STOPPED); base.emit('opencomplete', { type: 'opencomplete', time: mono() }); } }, 300); };
    base.close = () => { mlog('player.close', 'estado=' + base.state); clearTimeout(openTimer); if (globalThis.__vidProt) globalThis.__vidProt[index] = false; killPipe(); if (base.state !== ST.CLOSED) setState(ST.CLOSED); };

    const swimTo = (arg) => { const o = (arg && typeof arg === 'object') ? arg : { pts: arg }; const cur = base.__curPts !== undefined ? base.__curPts : startPts; const tgt = typeof o.pts !== 'number' ? undefined : (o.absolute ? o.pts : cur + o.pts); mlog('player.swim ->', JSON.stringify(o), 'atual=' + cur, 'alvo=' + tgt); clearTimeout(openTimer); if (typeof tgt === 'number' && isFinite(tgt)) { startPts = Math.max(0, tgt); base.__curPts = startPts; } killPipe(); { const sc = mySource(); if (sc) for (const bid of sc.buffers) { const b = buffers.get(bid); if (b) { b.parts.length = 0; b.eos = false; } } }   /* descarta o buffer antigo: o nrdjs anexa o conteudo da nova posicao; sem isso a reproducao recomecava dos dados velhos */
      if (base.state !== ST.CLOSED) { base.state = ST.PLAYING; setState(ST.STOPPED); } };

    base.disableAudio = () => {
      mlog('player.disableAudio');
      if (pipe) { for (const c of pipe.chains) if (c.kind === 'audio') c.kill(); pipe.chains = pipe.chains.filter(c => c.kind !== 'audio'); }
      const sc = mySource(); if (sc) for (const bid of sc.buffers) { const b = buffers.get(bid); if (b && b.type === 'audio') { b.parts.length = 0; b.eos = false; } }   // descarta o audio antigo
      setImmediate(() => base.emit('audiotrackchangestarted', { type: 'audiotrackchangestarted', time: mono() }));
      return { success: true };
    };
    base.enableAudio = () => {
      mlog('player.enableAudio');
      const go = (n) => {
        if (!pipe) return;
        const sc = mySource(); const ab = sc && sc.buffers.map(i => buffers.get(i)).filter(b => b && b.type === 'audio' && b.parts.length).pop();
        if (!ab) { if (n < 100) setTimeout(() => go(n + 1), 100); return; }
        if (pipe.chains.some(c => c.kind === 'audio')) return;
        pipe.chains.push(makeChain(ab, 'audio', pipe.st)); feed();
      };
      go(0); return { success: true };
    };
    base.swim2 = (a) => { swimTo(a); };
    base.swim = (pts) => { swimTo(pts); };
    base.stop = () => { mlog('player.stop', 'estado=' + base.state); killPipe(); rebase = true; { const sc = mySource(); if (sc) for (const bid of sc.buffers) { const b = buffers.get(bid); if (b) { b.parts.length = 0; b.eos = false; } } } if (base.state !== ST.CLOSED && base.state !== ST.STOPPED) setState(ST.STOPPED); };
    base.play = (ptsArg) => {
      mlog('player.play', JSON.stringify(ptsArg), 'startPts=' + startPts, 'estado=' + base.state);
      if (process.env.OPENSTACK) console.log('[play-stack]', ptsArg, '\n'+String(new Error().stack).split('\n').slice(1,60).filter(l=>!/nrdjs.min/.test(l)).join('\n'));
      if (typeof ptsArg === 'number') startPts = ptsArg; paused = false;
      const go = (n) => { if (base.state === ST.CLOSED) return; if (Date.now() - (globalThis.__gateTick || 0) < 1200) { setTimeout(() => go(n), 250); return; }   /* tela de perfis visivel: o video/audio pedido por tras so comeca quando ela sai */ if (!pipe && !startPipe()) { if (n < 100) setTimeout(() => go(n + 1), 100); return; } };
      setState(ST.PLAYING); go(0);
    };
    base.play2 = () => base.play();
    base.pause = () => { mlog('player.pause'); if (pipe) pipe.chains.forEach(c => c.signal('SIGSTOP')); paused = true; if (!stopAt) stopAt = Date.now(); clearInterval(pauseKeep); pauseKeep = setInterval(() => { try { const t = new Date(); fs.utimesSync(frameFile, t, t); } catch {} }, 500);   /* pausado: o ultimo quadro continua na tela (o host so considera o video vivo se o arquivo mudou ha <1,5s) */ pr.pausedAt = Date.now(); clearTimeout(pr.timer); pr.timer = null; setState(ST.PAUSED); };
    base.unpause = () => { mlog('player.unpause'); clearInterval(pauseKeep); paused = false; setState(ST.PLAYING); resumeIfRunnable(); };
    base.addEventListener = base.addListener;
    players.set(index, base);
    return p;
  }
  const factory = {
    createPlayer(index, cb) { const player = makePlayer(index); setImmediate(() => cb && cb({ success: true, path: player.path, player })); },
    destroyPlayer(i, cb) { const player = players.get(i); if (player) try { player.close(); } catch {} players.delete(i); cb && setImmediate(cb); },
  };
  return { mediarequest: mr, base, factory, closeAll() { cancelAttachWaiters(() => true); players.forEach(p => { try { p.close(); } catch {} }); } };
};
