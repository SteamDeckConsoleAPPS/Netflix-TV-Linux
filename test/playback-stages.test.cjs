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
    stages.flush();
    const text=fs.readFileSync(path.join(dir,'playback-stages.json'),'utf8');
    assert.equal(JSON.parse(text).counts.CDM_CREATE_CALL,1);
    assert.equal(JSON.parse(text).counts.CDM_UPDATE_CALL,0);
    assert.equal(text.includes('secret'),false);
    assert.equal(fs.statSync(path.join(dir,'playback-stages.json')).mode&0o077,0);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
test('decode counters coalesce disk writes without losing any events',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-paced-test-'));
  const scheduled=[], cancelled=[];
  try {
    const stages=createStages(dir,{schedule(callback,delay) { const timer={callback,delay,unref(){}}; scheduled.push(timer); return timer; },cancel(timer) { cancelled.push(timer); }});
    for(let i=0;i<1000;i++) { stages.mark('CDM_DECODE_CALL'); stages.mark('CDM_DECODE_OK'); }
    assert.equal(scheduled.length,1);
    assert.equal(scheduled[0].delay,250);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'playback-stages.json'))).counts.CDM_DECODE_OK,0);
    scheduled[0].callback();
    assert.equal(cancelled.length,0);
    const report=JSON.parse(fs.readFileSync(path.join(dir,'playback-stages.json')));
    assert.equal(report.counts.CDM_DECODE_CALL,1000);
    assert.equal(report.counts.CDM_DECODE_OK,1000);
    stages.mark('CDM_UPDATE_CALL');
    stages.close();
    assert.equal(cancelled.length,1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'playback-stages.json'))).counts.CDM_UPDATE_CALL,1);
    stages.mark('CDM_UPDATE_CALL');
    assert.equal(stages.snapshot().counts.CDM_UPDATE_CALL,1);
    assert.equal(scheduled.length,2);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
test('coalesced diagnostics cannot truncate a symlink target or shared file',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage-private-test-'));
  try {
    const target=path.join(dir,'preserve'), report=path.join(dir,'playback-stages.json');
    fs.writeFileSync(target,'unchanged',{mode:0o600});
    for(const link of [()=>fs.symlinkSync(target,report),()=>fs.linkSync(target,report)]) {
      link();
      const stages=createStages(dir); stages.mark('CDM_DECODE_CALL'); stages.close();
      assert.equal(fs.readFileSync(target,'utf8'),'unchanged');
      fs.unlinkSync(report);
    }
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
