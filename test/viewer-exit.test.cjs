'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { viewerExitCode, watchViewerExit } = require('../src/runtime/viewer-exit.cjs');

test('only an explicit normal viewer close returns success', () => {
  assert.equal(viewerExitCode(0, null), 0);
  assert.equal(viewerExitCode(0, undefined), 0);
  for (const code of [1, 70, 127, -1, null, undefined, '0', NaN]) {
    assert.equal(viewerExitCode(code, null), 70);
  }
});

test('signal exits are failures even if a zero code is supplied', () => {
  for (const signal of ['SIGSEGV', 'SIGTERM', 'SIGKILL', 'private-untrusted-value']) {
    assert.equal(viewerExitCode(null, signal), 70);
    assert.equal(viewerExitCode(0, signal), 70);
  }
});

test('normal and failed viewer exits reach the host exactly once', () => {
  for (const [code, signal, expected] of [[0, null, 0], [70, null, 70], [null, 'SIGSEGV', 70]]) {
    const viewer = new EventEmitter(), observed = [];
    watchViewerExit(viewer, {isRestarting:()=>false, onExit:value=>observed.push(value)});
    viewer.emit('exit', code, signal);
    viewer.emit('error', new Error('private-path-or-account-value'));
    assert.deepEqual(observed, [expected]);
  }
});

test('spawn errors become a fixed failure without reading the error payload', () => {
  const viewer = new EventEmitter(), observed = [];
  const error = new Proxy({}, {get(){ throw new Error('Error payload must not be read'); }});
  watchViewerExit(viewer, {isRestarting:()=>false, onExit:value=>observed.push(value)});
  viewer.emit('error', error);
  viewer.emit('exit', 0, null);
  assert.deepEqual(observed, [70]);
});

test('intentional reload handoff does not exit the old host from viewer events', () => {
  for (const event of ['exit', 'error']) {
    const viewer = new EventEmitter(), observed = [];
    let restarting = false;
    watchViewerExit(viewer, {isRestarting:()=>restarting, onExit:value=>observed.push(value)});
    restarting = true;
    if (event === 'exit') viewer.emit('exit', 70, null);
    else viewer.emit('error', new Error('private-path'));
    assert.deepEqual(observed, []);
  }
});

test('real child-process exit statuses preserve normal close and renderer failure', {timeout:5000}, async () => {
  for (const [status, expected] of [[0, 0], [70, 70]]) {
    const observed = await new Promise(resolve => {
      const child = spawn(process.execPath, ['-e', `process.exit(${status})`], {stdio:'ignore'});
      watchViewerExit(child, {isRestarting:()=>false, onExit:resolve});
    });
    assert.equal(observed, expected);
  }
});

test('a real missing executable is handled as a safe startup failure', {timeout:5000}, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv-viewer-error-'));
  try {
    const observed = await new Promise(resolve => {
      const child = spawn(path.join(directory, 'missing-viewer'), [], {stdio:'ignore'});
      watchViewerExit(child, {isRestarting:()=>false, onExit:resolve});
    });
    assert.equal(observed, 70);
  } finally { fs.rmSync(directory, {recursive:true,force:true}); }
});
