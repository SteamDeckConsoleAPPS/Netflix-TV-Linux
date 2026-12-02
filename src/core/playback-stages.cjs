'use strict';
const fs = require('node:fs');
const path = require('node:path');
const EVENTS = Object.freeze(['MANIFEST_REQUEST_BUILT','MANIFEST_ACCEPTED','LICENSE_REQUEST_CALL','POLICY_445',
  'CDM_CREATE_CALL','CDM_CREATE_OK','CDM_CREATE_FAILED','CDM_UPDATE_CALL','CDM_UPDATE_OK','CDM_UPDATE_FAILED',
  'CDM_DECRYPT_CALL','CDM_DECRYPT_OK','CDM_DECRYPT_FAILED','CDM_DECODE_CALL','CDM_DECODE_OK','CDM_DECODE_FAILED']);
function createStages(directory) {
  const counts = Object.fromEntries(EVENTS.map(key=>[key,0]));
  const hooks = {};
  function flush() {
    if (!directory) return;
    let fd;
    try {
      fd=fs.openSync(path.join(directory,'playback-stages.json'),fs.constants.O_CREAT|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
      const st=fs.fstatSync(fd);
      if (!st.isFile() || st.nlink!==1 || st.uid!==process.getuid() || (st.mode&0o077)) return;
      fs.ftruncateSync(fd,0);
      fs.writeSync(fd,JSON.stringify({schemaVersion:1,counts,hooks})+'\n');
    } catch {} finally { if(fd!==undefined) fs.closeSync(fd); }
  }
  flush();
  return { mark(event) { if(EVENTS.includes(event)) { counts[event]++; flush(); } },
    hook(event, installed) { if(EVENTS.includes(event) && typeof installed==='boolean') { hooks[event]=installed; flush(); } },
    snapshot() { return {counts:{...counts},hooks:{...hooks}}; } };
}
const stages=createStages(process.env.NETFLIX_TV_RUNTIME_DIR);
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
