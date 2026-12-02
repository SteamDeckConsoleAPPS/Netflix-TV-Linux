'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkGraphics } = require('../packaging/graphics-check.cjs');
const success = {schemaVersion:1,status:'ready',code:'GRAPHICS_READY',backend:'x11'};
const ready = {status:0,stdout:JSON.stringify(success)};

test('graphics check uses the real probe with bounded execution and shared display selection', () => {
  const result=checkGraphics('/package',{env:{DISPLAY:':1',SteamGamepadUI:'1'},run:(command,args,options)=>{
    assert.equal(command,'/package/opt/netflix-tv/native/scene_viewer'); assert.deepEqual(args,['--check-graphics']);
    assert.equal(options.timeout,8000); assert.equal(options.maxBuffer,16384);
    assert.equal(options.env.SDL_VIDEODRIVER,'x11'); assert.equal(options.env.NETFLIX_FULLSCREEN,'1');
    return {...ready,stderr:'PRIVATE-TOKEN-DO-NOT-RETAIN'};
  }});
  assert.deepEqual(result,success); assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('Wayland-only check selects the same session used by the runtime', t => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ntv-probe-wayland-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const result=checkGraphics('/package',{env:{WAYLAND_DISPLAY:'wayland-0',XDG_RUNTIME_DIR:directory},run:(_c,_a,options)=>{
    assert.equal(options.env.SDL_VIDEODRIVER,'wayland');
    return {status:0,stdout:JSON.stringify({...success,backend:'wayland'})};
  }});
  assert.equal(result.backend,'wayland'); assert.equal(result.code,'GRAPHICS_READY');
});

test('no display and malformed environment fail before a native subprocess starts', () => {
  const run=()=>{throw new Error('must not run');};
  assert.equal(checkGraphics('/package',{env:{},run}).code,'DISPLAY_UNAVAILABLE');
  assert.equal(checkGraphics('/package',{env:{DISPLAY:'$(PRIVATE)'},run}).code,'DISPLAY_ENV_INVALID');
  assert.equal(checkGraphics('/package',{env:{DISPLAY:':0'},displayBackend:'invalid',run}).code,'DISPLAY_BACKEND_INVALID');
});

test('timeout, crashes, malformed and contradictory native results never claim success', () => {
  for (const [result,code] of [
    [{status:null,error:{code:'ETIMEDOUT',message:'PRIVATE'}},'GRAPHICS_TIMEOUT'],
    [{status:null,error:{code:'ENOENT'}},'GRAPHICS_PROBE_FAILED'],
    [{status:null,signal:'SIGSEGV'},'GRAPHICS_PROBE_FAILED'],
    [{status:0,stdout:'PRIVATE'},'GRAPHICS_PROBE_FAILED'],
    [{status:70,stdout:ready.stdout},'GRAPHICS_PROBE_FAILED'],
    [{status:0,stdout:JSON.stringify({...success,backend:'wayland'})},'GRAPHICS_PROBE_FAILED'],
    [{status:0,stdout:JSON.stringify({...success,code:'PRIVATE'})},'GRAPHICS_PROBE_FAILED']
  ]) assert.equal(checkGraphics('/package',{env:{DISPLAY:':0'},run:()=>result}).code,code);
});

test('each real graphics initialization failure survives as a fixed code without raw payloads', () => {
  for (const code of ['SDL_INIT_FAILED','WINDOW_CREATE_FAILED','GL_CONTEXT_FAILED','GL_SHADER_FAILED','GL_RENDER_FAILED']) {
    const report={...success,status:'failed',code};
    const result=checkGraphics('/package',{env:{DISPLAY:':0'},run:()=>({status:70,stdout:JSON.stringify({...report,token:'PRIVATE',message:'PRIVATE'}),stderr:'PRIVATE'})});
    assert.deepEqual(result,report);
  }
});
