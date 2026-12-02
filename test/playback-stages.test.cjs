'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createStages,instrumentStages}=require('../src/core/playback-stages.cjs');
test('stage diagnostics reject arbitrary fields and never persist payloads',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-test-'));
  try {
    const stages=createStages(dir);
    stages.mark('CDM_CREATE_CALL'); stages.mark('cookie=secret');
    stages.mark({token:'secret'}); stages.hook('LICENSE_REQUEST_CALL',true);
    const text=fs.readFileSync(path.join(dir,'playback-stages.json'),'utf8');
    assert.equal(JSON.parse(text).counts.CDM_CREATE_CALL,1);
    assert.equal(JSON.parse(text).counts.CDM_UPDATE_CALL,0);
    assert.equal(text.includes('secret'),false);
    assert.equal(fs.statSync(path.join(dir,'playback-stages.json')).mode&0o077,0);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
test('instrumentation reports absent or ambiguous hooks instead of implying zero calls',()=>{
  const stages=createStages();
  const anchor='e.viewableIds=void 0;';
  assert.equal(instrumentStages(anchor+anchor,stages),anchor+anchor);
  assert.equal(stages.snapshot().hooks.MANIFEST_REQUEST_BUILT,false);
  assert.match(instrumentStages(anchor,stages),/__playbackStage/);
  assert.equal(stages.snapshot().hooks.MANIFEST_REQUEST_BUILT,true);
  assert.equal(stages.snapshot().hooks.LICENSE_REQUEST_CALL,false);
});
