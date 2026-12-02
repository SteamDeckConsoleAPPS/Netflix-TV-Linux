'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createPrivateFifos } = require('../src/core/private-fifo.cjs');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv-fifo-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('actual Python creates private named pipes and a real request/response exchange works', { timeout: 5000 }, async t => {
  const directory = fixture(t), request = path.join(directory, 'request'), response = path.join(directory, 'response');
  assert.equal(createPrivateFifos([request, response]), 2);
  for (const file of [request, response]) {
    const stat = fs.lstatSync(file);
    assert.equal(stat.isFIFO(), true); assert.equal(stat.mode & 0o7777, 0o600); assert.equal(stat.nlink, 1);
    if (process.getuid) assert.equal(stat.uid, process.getuid());
  }
  const receive = fs.promises.readFile(request, 'utf8');
  await fs.promises.writeFile(request, '{"operation":"synthetic-request"}\n');
  assert.equal(await receive, '{"operation":"synthetic-request"}\n');
  const reply = fs.promises.readFile(response, 'utf8');
  await fs.promises.writeFile(response, '{"result":"synthetic-response"}\n');
  assert.equal(await reply, '{"result":"synthetic-response"}\n');
});

test('paths remain literal argv values without a shell or external coreutils dependency', t => {
  const directory = fixture(t), file = path.join(directory, 'literal;$(not-a-command)');
  let observed = false;
  createPrivateFifos([file], { run(command, args, options) {
    assert.equal(command, 'python3'); assert.deepEqual(args.slice(0, 2), ['-I', '-c']); assert.equal(args.at(-1), file);
    assert.equal(args[2].includes(file), false); assert.equal(options.shell, false);
    assert.equal(options.timeout, 5000); assert.equal(options.maxBuffer, 4096);
    observed = true; return spawnSync(command, args, options);
  } });
  assert.equal(observed, true); assert.equal(fs.lstatSync(file).isFIFO(), true);
});

test('isolated Python ignores current-directory and PYTHONPATH startup hooks', t => {
  const directory = fixture(t), file = path.join(directory, 'fifo'), marker = path.join(directory, 'unexpected-hook');
  fs.writeFileSync(path.join(directory, 'sitecustomize.py'), 'from pathlib import Path\nPath(' + JSON.stringify(marker) + ').write_text("hook-executed")\n');
  createPrivateFifos([file], { run(command, args, options) {
    return spawnSync(command, args, { ...options, cwd: directory, env: { ...process.env, PYTHONPATH: directory } });
  } });
  assert.equal(fs.existsSync(marker), false); assert.equal(fs.lstatSync(file).isFIFO(), true);
});

test('unsafe parents, invalid paths and duplicate targets fail before any subprocess', t => {
  const directory = fixture(t), publicDir = path.join(directory, 'public'), link = path.join(directory, 'linked');
  fs.mkdirSync(publicDir, { mode: 0o755 }); fs.chmodSync(publicDir, 0o755); fs.symlinkSync(directory, link);
  let calls = 0; const run = () => { calls++; throw new Error('must not run'); };
  for (const files of [[], ['relative'], [path.join(directory, 'a'), path.join(directory, 'a')], ['x'.repeat(4097)], [null]]) {
    assert.throws(() => createPrivateFifos(files, { run }), { code: 'FIFO_PATH_INVALID' });
  }
  for (const files of [[path.join(publicDir, 'fifo')], [path.join(link, 'fifo')], [path.join(directory, 'absent/fifo')]]) {
    assert.throws(() => createPrivateFifos(files, { run }), { code: 'FIFO_PARENT_UNSAFE' });
  }
  assert.equal(calls, 0); assert.deepEqual(fs.readdirSync(publicDir), []);
});

test('existing files and symlinks are never replaced or followed', t => {
  const directory = fixture(t), outside = path.join(directory, 'outside'), link = path.join(directory, 'link');
  fs.writeFileSync(outside, 'keep private bytes', { mode: 0o600 }); fs.symlinkSync(outside, link);
  for (const file of [outside, link]) assert.throws(() => createPrivateFifos([file]), { code: 'FIFO_TARGET_EXISTS' });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep private bytes'); assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
});

test('a race on the second target rolls back only the FIFO this subprocess created', t => {
  const directory = fixture(t), first = path.join(directory, 'first'), second = path.join(directory, 'second');
  assert.throws(() => createPrivateFifos([first, second], { run(command, args, options) {
    fs.writeFileSync(second, 'keep raced file', { mode: 0o600 });
    return spawnSync(command, args, options);
  } }), { code: 'FIFO_CREATE_FAILED' });
  assert.equal(fs.existsSync(first), false); assert.equal(fs.readFileSync(second, 'utf8'), 'keep raced file');
});

test('subprocess timeouts, missing executables and bogus success return fixed errors only', t => {
  const directory = fixture(t), file = path.join(directory, 'fifo');
  for (const result of [{status:1,stderr:'PRIVATE_PATH_OR_TOKEN'}, {status:null,error:{code:'ETIMEDOUT',message:'PRIVATE'}},
    {status:null,error:{code:'ENOENT'}}, {status:null,signal:'SIGSEGV'}, {status:0}, null]) {
    assert.throws(() => createPrivateFifos([file], {run:()=>result}), error => error.code === 'FIFO_CREATE_FAILED' && !error.message.includes('PRIVATE'));
  }
  assert.throws(() => createPrivateFifos([file], {run:()=>{throw new Error('PRIVATE');}}), error => error.code === 'FIFO_CREATE_FAILED' && !error.message.includes('PRIVATE'));
});
