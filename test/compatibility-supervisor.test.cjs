'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { superviseCompatibility } = require('../src/core/compatibility-supervisor.cjs');

function fixture(t, script) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-supervisor-test-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const frames = path.join(root, 'frames'); fs.mkdirSync(frames, { mode: 0o700 });
  const entry = path.join(root, 'host.cjs'); fs.writeFileSync(entry, script);
  return {
    root,
    plan: { executable: process.execPath, args: [entry], runtimeDirectory: root,
      env: { NETFLIX_TV_FRAME_DIR: frames, TEST_RESULT: path.join(root, 'result.json'), FAKELOGIN: 'initial', INJECT: '1000:enter' } }
  };
}

test('supervisor waits through login handover and preserves the viewer and frame directory', async t => {
  const f = fixture(t, `const fs=require('node:fs');
    if (!process.env.VIEWER_PID) {
      process.send({type:'netflix-tv-reload',reason:'login',viewerPid:process.pid},()=>process.exit(0));
    } else setTimeout(()=>{
      fs.writeFileSync(process.env.TEST_RESULT,JSON.stringify({viewer:process.env.VIEWER_PID,frames:fs.existsSync(process.env.NETFLIX_TV_FRAME_DIR),login:process.env.FAKELOGIN,injected:process.env.INJECT||null}));
      process.exit(0);
    },75);`);
  const result = await superviseCompatibility(f.plan);
  assert.equal(result.exitCode, 0); assert.equal(result.hostRestarts, 1);
  const observed = JSON.parse(fs.readFileSync(f.plan.env.TEST_RESULT, 'utf8'));
  assert.ok(Number(observed.viewer) > 1); assert.equal(observed.frames, true);
  assert.equal(observed.login, ''); assert.equal(observed.injected, null);
  assert.equal(fs.existsSync(f.plan.env.NETFLIX_TV_FRAME_DIR), false);
});

test('unrecognized messages do not request a restart', async t => {
  const f = fixture(t, `process.send({type:'netflix-tv-reload',reason:'unrecognized',viewerPid:0},()=>process.exit(0));`);
  const result = await superviseCompatibility(f.plan);
  assert.equal(result.exitCode, 0); assert.equal(result.hostRestarts, 0);
  assert.equal(fs.existsSync(f.plan.env.NETFLIX_TV_FRAME_DIR), false);
});

test('a surviving viewer stderr descriptor does not block the replacement host', async t => {
  const f = fixture(t, `const fs=require('node:fs');
    if (!process.env.VIEWER_PID) {
      const viewer=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>process.exit(0),1000)'],{stdio:['ignore','ignore','inherit']});
      fs.writeFileSync(process.env.TEST_RESULT,String(viewer.pid));
      process.send({type:'netflix-tv-reload',reason:'login',viewerPid:viewer.pid},()=>process.exit(0));
    } else process.exit(0);`);
  let helperPid;
  t.after(() => { if (helperPid) try { process.kill(helperPid, 'SIGTERM'); } catch {} });
  const started = Date.now();
  const result = await superviseCompatibility(f.plan);
  helperPid = Number(fs.readFileSync(f.plan.env.TEST_RESULT, 'utf8'));
  assert.equal(result.hostRestarts, 1);
  assert.ok(Date.now() - started < 900, 'handover should not wait for inherited stderr to close');
});

test('stop during a pending handover closes the host without restarting', async t => {
  const f = fixture(t, `const fs=require('node:fs');process.send({type:'netflix-tv-reload',reason:'login',viewerPid:0},()=>fs.writeFileSync(process.env.TEST_RESULT,'ready'));setInterval(()=>{},1000);`);
  const controller = new AbortController();
  const completed = superviseCompatibility(f.plan, { signal: controller.signal });
  const until = Date.now() + 2000;
  while (!fs.existsSync(f.plan.env.TEST_RESULT) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(f.plan.env.TEST_RESULT), true);
  controller.abort();
  const result = await completed;
  assert.equal(result.hostRestarts, 0); assert.equal(result.stopReason, 'requested');
  assert.equal(fs.existsSync(f.plan.env.NETFLIX_TV_FRAME_DIR), false);
});

test('spawn failure removes only the per-instance frame directory', async t => {
  const f = fixture(t, ''); f.plan.executable = path.join(f.root, 'does-not-exist');
  fs.writeFileSync(path.join(f.root, 'retained-diagnostic.json'), '{}');
  await assert.rejects(superviseCompatibility(f.plan), { code: 'ENOENT' });
  assert.equal(fs.existsSync(f.plan.env.NETFLIX_TV_FRAME_DIR), false);
  assert.equal(fs.existsSync(path.join(f.root, 'retained-diagnostic.json')), true);
});

function fixtureViewer(t, root) {
  const native = path.join(root, 'native'); fs.mkdirSync(native, { mode: 0o700 });
  const executable = path.join(native, 'scene_viewer');
  fs.copyFileSync('/bin/sleep', executable); fs.chmodSync(executable, 0o700);
  let pid;
  t.after(() => { if (pid) try { process.kill(pid, 'SIGKILL'); } catch {} });
  return { native, executable, remember: value => { pid = value; } };
}
function running(pid) {
  if (process.platform === 'darwin') { const r = require('node:child_process').spawnSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], {encoding:'utf8'}); return r.status === 0 && !!r.stdout.trim() && !/^[ZX]/.test(r.stdout.trim()); }
  try { const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8'); return !['Z', 'X'].includes(stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3)); }
  catch { return false; }
}

test('first-host hard exit cleans an announced owned viewer with matching executable identity', async t => {
  const f = fixture(t, `const fs=require('node:fs');
    const viewer=require('node:child_process').spawn(process.env.TEST_VIEWER,['60'],{stdio:'ignore'});
    fs.writeFileSync(process.env.TEST_RESULT,String(viewer.pid));
    process.send({type:'netflix-tv-viewer',viewerPid:viewer.pid},()=>setTimeout(()=>process.kill(process.pid,'SIGKILL'),30));`);
  const viewer = fixtureViewer(t, f.root);
  f.plan.env.NETFLIX_TV_NATIVE_DIR = viewer.native; f.plan.env.TEST_VIEWER = viewer.executable;
  const result = await superviseCompatibility(f.plan);
  const pid = Number(fs.readFileSync(f.plan.env.TEST_RESULT, 'utf8')); viewer.remember(pid);
  assert.equal(result.signal, 'SIGKILL'); assert.equal(result.hostRestarts, 0);
  const until = Date.now() + 1000;
  while (running(pid) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(running(pid), false);
});

test('announced PID with a different executable is not killed by helper cleanup', async t => {
  const f = fixture(t, `const fs=require('node:fs');
    const viewer=require('node:child_process').spawn('/bin/sleep',['60'],{stdio:'ignore'});
    fs.writeFileSync(process.env.TEST_RESULT,String(viewer.pid));
    process.send({type:'netflix-tv-viewer',viewerPid:viewer.pid},()=>process.exit(0));`);
  const viewer = fixtureViewer(t, f.root); f.plan.env.NETFLIX_TV_NATIVE_DIR = viewer.native;
  const result = await superviseCompatibility(f.plan);
  const pid = Number(fs.readFileSync(f.plan.env.TEST_RESULT, 'utf8')); viewer.remember(pid);
  assert.equal(result.exitCode, 0); assert.equal(running(pid), true);
});

test('repeated immediate reloads stop with a precise error rather than looping forever', async t => {
  const f = fixture(t, `process.send({type:'netflix-tv-reload',reason:'retry',viewerPid:0},()=>process.exit(0));`);
  await assert.rejects(superviseCompatibility(f.plan), { code: 'RUNTIME_RELOAD_LIMIT' });
  assert.equal(fs.existsSync(f.plan.env.NETFLIX_TV_FRAME_DIR), false);
});
