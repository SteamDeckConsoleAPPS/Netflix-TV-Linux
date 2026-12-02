'use strict';
const fs = require('node:fs');
const path = require('node:path');
const EVENTS = Object.freeze(['MANIFEST_REQUEST_BUILT','MANIFEST_ACCEPTED','LICENSE_REQUEST_CALL','POLICY_445',
  'CDM_CREATE_CALL','CDM_CREATE_OK','CDM_CREATE_FAILED','CDM_UPDATE_CALL','CDM_UPDATE_OK','CDM_UPDATE_FAILED',
  'CDM_DECRYPT_CALL','CDM_DECRYPT_OK','CDM_DECRYPT_FAILED','CDM_DECODE_CALL','CDM_DECODE_OK','CDM_DECODE_FAILED']);
function createStages(directory, { schedule = setTimeout, cancel = clearTimeout } = {}) {
  const counts = Object.fromEntries(EVENTS.map(key=>[key,0]));
  const hooks = {};
  let pending = null, dirty = true, closed = false;
  function flush() {
    if (pending !== null) { cancel(pending); pending = null; }
    if (!directory || !dirty) return;
    dirty = false;
    let fd;
    try {
      fd=fs.openSync(path.join(directory,'playback-stages.json'),fs.constants.O_CREAT|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
      const st=fs.fstatSync(fd);
      if (!st.isFile() || st.nlink!==1 || st.uid!==process.getuid() || (st.mode&0o077)) return;
      fs.ftruncateSync(fd,0);
      fs.writeSync(fd,JSON.stringify({schemaVersion:1,counts,hooks})+'\n');
    } catch {} finally { if(fd!==undefined) { try { fs.closeSync(fd); } catch {} } }
  }
  function changed() {
    dirty = true;
    if (!directory || pending !== null) return;
    // CDM decode calls can arrive many times per second. Keep recording exact
    // in-memory counters without putting synchronous file I/O in every call.
    pending = schedule(() => { pending = null; flush(); }, 250);
    pending?.unref?.();
  }
  flush();
  return { mark(event) { if(!closed && EVENTS.includes(event)) { counts[event]++; changed(); } },
    hook(event, installed) { if(!closed && EVENTS.includes(event) && typeof installed==='boolean') { hooks[event]=installed; changed(); } },
    snapshot() { return {counts:{...counts},hooks:{...hooks}}; },
    flush,
    close() { if (!closed) { closed = true; flush(); } } };
}
const stages=createStages(process.env.NETFLIX_TV_RUNTIME_DIR);
process.once('exit', () => stages.close());
// Hooks send only a fixed event name, never a request, response or session identifier.
function instrumentStages(code, recorder=stages) {
  const replacements=[
    ['MANIFEST_REQUEST_BUILT','e.viewableIds=void 0;','e.viewableIds=void 0;globalThis.__playbackStage("MANIFEST_REQUEST_BUILT");'],
    ['MANIFEST_ACCEPTED','var q=l?l.getLdlResolutionLimit():void 0;','globalThis.__playbackStage("MANIFEST_ACCEPTED");var q=l?l.getLdlResolutionLimit():void 0;'],
    ['LICENSE_REQUEST_CALL','h.A.license(e,this._pboLinks,u).then(d,d)}','(globalThis.__playbackStage("LICENSE_REQUEST_CALL"),h.A.license(e,this._pboLinks,u)).then(d,d)}']
  ];
  for(const [event,anchor,replacement] of replacements) {
    const installed=code.split(anchor).length===2;
    recorder.hook(event,installed);
    if(installed) code=code.replace(anchor,replacement);
  }
  return code;
}
module.exports={stages,createStages,instrumentStages};
