'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { copyNative, askForSetup } = require('../packaging/launch.cjs');
const { packagedEnvironment } = require('../src/core/packaged-environment.cjs');

test('packaged environment ignores arbitrary desktop loader and Python settings', () => {
  assert.deepEqual(packagedEnvironment({PATH:'/untrusted',LD_LIBRARY_PATH:'/untrusted',PYTHONHOME:'/untrusted'}), {});
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv-appdir-'));
  try {
    fs.mkdirSync(path.join(root, 'usr/bin'), {recursive:true}); fs.writeFileSync(path.join(root, 'usr/bin/node'), 'fixture');
    const env = packagedEnvironment({NETFLIX_TV_APPDIR:root,LD_LIBRARY_PATH:'/untrusted',PYTHONHOME:'/untrusted'}, path.join(root,'usr/bin/node'));
    assert.equal(env.PYTHONHOME,path.join(root,'usr'));
    assert.ok(!Object.values(env).some(value=>value.includes('/untrusted')));
    assert.throws(()=>packagedEnvironment({NETFLIX_TV_APPDIR:root},process.execPath),{code:'PACKAGED_RUNTIME_INVALID'});
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('channel launch preserves saved preferences and rejects a configuration symlink', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ntv-channel-'));
  const names=['NETFLIX_TV_APPDIR','NETFLIX_TV_FONTCONFIG_FILE','FONTCONFIG_FILE','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME'];
  const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  const appMain=require('../src/app/main.cjs'), original=appMain.main;
  try {
    process.env.NETFLIX_TV_APPDIR=root;
    for (const [key,dir] of [['XDG_CONFIG_HOME','config'],['XDG_DATA_HOME','data'],['XDG_CACHE_HOME','cache'],['XDG_STATE_HOME','state']]) process.env[key]=path.join(root,dir);
    const app=path.join(root,'opt/netflix-tv'); fs.mkdirSync(path.join(app,'native'),{recursive:true});
    fs.writeFileSync(path.join(app,'native/cdmhost'),'fixture');
    const manifest={sourceRevision:'b'.repeat(40),native:{cdmhost:crypto.createHash('sha256').update('fixture').digest('hex')},channel:'main',version:'test'};
    fs.writeFileSync(path.join(app,'package-manifest.json'),JSON.stringify(manifest));
    const configDir=path.join(root,'config/netflix-tv-appimage'); fs.mkdirSync(configDir,{recursive:true,mode:0o700});
    const settings=path.join(configDir,'main.json');
    const content=JSON.stringify({assetsDir:path.join(root,'assets'),uiMode:'service',frameFormat:'rgba',nativeDir:'/previous/revision'});
    fs.writeFileSync(settings,content,{mode:0o600});
    let launchPath;
    appMain.main=async args=>{ launchPath=args[1]; const value=JSON.parse(fs.readFileSync(launchPath)); assert.equal(value.uiMode,'service'); assert.equal(value.frameFormat,'rgba'); assert.notEqual(value.nativeDir,'/previous/revision'); return 0; };
    assert.equal(await require('../packaging/launch.cjs').main([]),0);
    assert.equal(fs.readFileSync(settings,'utf8'),content);
    assert.equal(fs.existsSync(launchPath),false);
    const report=JSON.parse(fs.readFileSync(path.join(root,'state/netflix-tv-appimage/startup-main.json')));
    assert.equal(report.code,'HOST_EXITED');
    appMain.main=async ()=>2;
    await assert.rejects(require('../packaging/launch.cjs').main([]),{code:'HOST_FAILED'});
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state/netflix-tv-appimage/startup-main.json'))).code,'HOST_FAILED');
    fs.unlinkSync(settings); const outside=path.join(root,'outside'); fs.writeFileSync(outside,content,{mode:0o600}); fs.symlinkSync(outside,settings);
    await assert.rejects(require('../packaging/launch.cjs').main([]),{code:'UNSAFE_CONFIG'});
    assert.equal(fs.readFileSync(outside,'utf8'),content);
  } finally {
    appMain.main=original;
    for (const name of names) { if(previous[name] === undefined) delete process.env[name]; else process.env[name]=previous[name]; }
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test('setup cancellation is distinct from a broken SDL dialog or missing executable', () => {
  const env={DISPLAY:':0',SDL_VIDEODRIVER:'untrusted',SteamGamepadUI:'0'};
  for (const [result,accepted] of [[{status:0},true],[{status:1},false]]) {
    assert.equal(askForSetup('/package',{env,run:(command,args,options)=>{
      assert.equal(command,'/package/usr/bin/netflix-tv-dialog'); assert.equal(args[0],'--question');
      assert.equal(options.env.SDL_VIDEODRIVER,'x11'); assert.equal('SteamGamepadUI' in options.env,false);
      return result;
    }}),accepted);
  }
  for (const result of [{status:2},{status:null,error:{code:'ENOENT'}},{status:null,signal:'SIGSEGV'},{status:1,error:{code:'ETIMEDOUT'}}]) {
    assert.throws(()=>askForSetup('/package',{env,run:()=>result}),{code:'SETUP_DIALOG_FAILED'});
  }
  assert.throws(()=>askForSetup('/package',{env:{},run:()=>{throw new Error('must not launch');}}),{code:'DISPLAY_UNAVAILABLE'});
});

test('bundled font configuration uses an escaped absolute path and rejects symlinks', () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ntv-fonts-'));
  const before=process.env.NETFLIX_TV_FONTCONFIG_FILE, fontBefore=process.env.FONTCONFIG_FILE;
  try {
    const config=require('../packaging/fontconfig.cjs').prepareFontConfig(root+'/special&name',root+'/cache','d'.repeat(40));
    const xml=fs.readFileSync(config,'utf8'); assert.ok(xml.includes('special&amp;name/opt/netflix-tv/src/fonts'));
    assert.equal(fs.statSync(config).mode&0o777,0o600);
    fs.unlinkSync(config);fs.symlinkSync(path.join(root,'unrelated'),config);
    assert.throws(()=>require('../packaging/fontconfig.cjs').prepareFontConfig(root,root+'/cache','d'.repeat(40)),/Unsafe font configuration/);
  } finally {
    if(before===undefined)delete process.env.NETFLIX_TV_FONTCONFIG_FILE;else process.env.NETFLIX_TV_FONTCONFIG_FILE=before;
    if(fontBefore===undefined)delete process.env.FONTCONFIG_FILE;else process.env.FONTCONFIG_FILE=fontBefore;
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test('native cache verifies package bytes, repairs changed files and rejects symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv-image-cache-'));
  try {
    const native = path.join(root, 'opt/netflix-tv/native'); fs.mkdirSync(native,{recursive:true});
    const bytes=Buffer.from('native fixture'); fs.writeFileSync(path.join(native,'scene_viewer'),bytes);
    const manifest={sourceRevision:'a'.repeat(40),native:{scene_viewer:crypto.createHash('sha256').update(bytes).digest('hex')}};
    const cache=path.join(root,'cache');
    const selected=copyNative(root,cache,manifest); const target=path.join(selected,'scene_viewer');
    assert.equal(fs.statSync(target).mode & 0o777,0o700);
    fs.writeFileSync(target,'changed'); copyNative(root,cache,manifest); assert.deepEqual(fs.readFileSync(target),bytes);
    fs.unlinkSync(target); fs.symlinkSync(path.join(native,'scene_viewer'),target);
    assert.throws(()=>copyNative(root,cache,manifest),/Unsafe native cache/);
    fs.unlinkSync(target); fs.writeFileSync(path.join(native,'scene_viewer'),'corrupt');
    assert.throws(()=>copyNative(root,cache,manifest),/Invalid native file/);
    assert.throws(()=>copyNative(root,cache,{...manifest,sourceRevision:'../escape'}),/Invalid source revision/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
