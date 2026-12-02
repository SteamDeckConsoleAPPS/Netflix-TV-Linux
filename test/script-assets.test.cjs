'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { createScriptAssets } = require('../src/core/script-assets.cjs');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const build = '20261016_37301';
const oldBase = 'https://secure.netflix.com/us/tvui/ql/20261016/37301/release/';
const newBase = 'https://secure.netflix.com/us/tvui/ql/20261104/53777/release_v8/';
const bytes = Buffer.from('globalThis.fixture = "new";');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-scripts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const assetsDir = path.join(root, 'assets'), cacheDir = path.join(root, 'cache'); fs.mkdirSync(assetsDir);
  const rel = path.join(assetsDir, 'tvui/apps/gibbontvui', build, 'release'); fs.mkdirSync(rel, { recursive: true });
  return { root, assetsDir, cacheDir, rel, defaultBuild: build };
}
function save(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content, { mode: 0o600 }); }

test('explicit release URL resolves its own build and never loads October chunks', t => {
  const options = fixture(t); save(path.join(options.rel, 'darwinMain.js'), 'wrong old chunk'); let downloads = 0;
  const loader = createScriptAssets({ ...options, transport(request) { downloads++; assert.equal(request.url, newBase + 'darwinMain.js'); assert.equal(request.timeoutMs, 15000); assert.equal(request.maxBytes, 16 * 1024 * 1024); return bytes; } });
  const result = loader.load({ filename: 'darwinMain.js', url: newBase + 'darwinMain.js', headers: { 'X-Gibbon-Hash': 'sha256=' + digest(bytes) } });
  assert.equal(result.build, '20261104_53777'); assert.equal(result.release, 'release_v8'); assert.equal(result.kind, 'ql'); assert.equal(result.hashVerified, true); assert.equal(result.code, bytes.toString());
  assert.match(result.file, /ql\/20261104_53777\/release_v8\//); assert.equal(downloads, 1);
  assert.equal(fs.readFileSync(path.join(options.rel, 'darwinMain.js'), 'utf8'), 'wrong old chunk');
  assert.equal(loader.load({ url: newBase + 'darwinMain.js' }).sha256, result.sha256); assert.equal(downloads, 1);
});

test('only relative filenames inherit the selected default release, with base64 digest validation', t => {
  const options = fixture(t); const original = path.join(options.rel, 'chunk.js'); save(original, bytes);
  const loader = createScriptAssets({ ...options, transport() { throw new Error('offline baseline must not download'); } });
  const result = loader.load({ filename: 'chunk.js', headers: ['X-Gibbon-Hash: sha256=' + Buffer.from(digest(bytes), 'hex').toString('base64')] });
  assert.equal(result.url, oldBase + 'chunk.js'); assert.equal(result.code, bytes.toString()); assert.equal(result.hashVerified, true);
  const report = fs.readFileSync(path.join(result.directory, 'asset.json'), 'utf8');
  assert.equal(report.includes('https:'), false); assert.equal(JSON.parse(report).sha256, digest(bytes));
  assert.equal(fs.statSync(result.file).mode & 0o777, 0o600);
});

test('NRDJS supports both original cache aliases and uses full URL hashes for the new cache', t => {
  const url = 'https://occ-0-3376-1380.1.nflxso.net/genc/nrdjs/v5.0.157-8604/nrdjs.min.js?device_type=NFANDROID2-PRV';
  for (const hostAlias of [false, true]) {
    const options = fixture(t), parsed = new URL(url);
    const alias = (hostAlias ? url.replace(/^https:\/\//, '') : parsed.pathname + parsed.search).replace(/[^A-Za-z0-9._-]/g, '_').slice(-150);
    save(path.join(options.rel, 'ext', alias), bytes);
    const loader = createScriptAssets({ ...options, transport() { throw new Error('legacy cache must be usable offline'); } });
    const result = loader.load({ url, expectedSha256: digest(bytes) });
    assert.equal(result.kind, 'external'); assert.equal(result.code, bytes.toString()); assert.equal(result.urlHash, digest(url));
    assert.equal(fs.readFileSync(path.join(result.directory, 'asset.json'), 'utf8').includes('device_type'), false);
  }
});

test('hash failure preserves original assets and does not install a partial cache entry', t => {
  const options = fixture(t), original = path.join(options.rel, 'chunk.js'); save(original, bytes);
  const loader = createScriptAssets({ ...options, transport() { throw new Error('must not fetch after cached hash failure'); } });
  assert.throws(() => loader.load({ filename: 'chunk.js', expectedSha256: '0'.repeat(64) }), { code: 'SCRIPT_INTEGRITY' });
  assert.equal(fs.readFileSync(original, 'utf8'), bytes.toString());
  assert.deepEqual(fs.readdirSync(path.join(options.cacheDir, 'script-assets')), []);
});

test('cached bytes are checked again before returning source, including when service supplied no hash', t => {
  const options = fixture(t); let downloads = 0;
  const loader = createScriptAssets({ ...options, transport() { downloads++; return bytes; } });
  const result = loader.load({ url: newBase + 'entry.js' }); assert.equal(result.hashVerified, false);
  fs.writeFileSync(result.file, 'tampered', { mode: 0o600 });
  assert.throws(() => loader.load({ url: newBase + 'entry.js' }), { code: 'SCRIPT_INTEGRITY' }); assert.equal(downloads, 1);
});

test('URL policy rejects credentials, traversal, redirects to non-CDN origins and insecure schemes before transport', t => {
  const options = fixture(t); let downloads = 0;
  const loader = createScriptAssets({ ...options, transport() { downloads++; return bytes; } });
  for (const url of ['http://secure.netflix.com/entry.js', 'https://evil.example/entry.js', 'https://assets.nflxext.com.evil.example/entry.js', 'https://user:password@secure.netflix.com/entry.js', 'https://secure.netflix.com:444/entry.js', newBase + '../entry.js', newBase + '%2e%2e/entry.js', newBase + '%252e%252e/entry.js', newBase + 'entry.js#fragment', newBase + 'entry.js?access_token=private']) assert.throws(() => loader.load({ url }), { code: 'SCRIPT_URL' });
  assert.throws(() => loader.load({ filename: '../entry.js' }), { code: 'SCRIPT_NAME' });
  assert.throws(() => loader.load({ url: newBase + 'entry.js', headers: { Cookie: 'private' } }), { code: 'SCRIPT_HEADERS' });
  assert.equal(downloads, 0);
});

test('downloaded size and digest failures leave no staged source', t => {
  for (const wrong of ['size', 'digest', 'transport']) {
    const options = fixture(t);
    const loader = createScriptAssets({ ...options, maxBytes: 32, timeoutMs: 2000, transport(request) { assert.equal(request.maxBytes, 32); assert.equal(request.timeoutMs, 2000); if (wrong === 'transport') throw new Error('private error'); return wrong === 'size' ? Buffer.alloc(33) : bytes; } });
    assert.throws(() => loader.load({ url: newBase + 'entry.js', expectedSha256: '0'.repeat(64) }), { code: wrong === 'size' ? 'SCRIPT_SIZE' : wrong === 'transport' ? 'SCRIPT_DOWNLOAD' : 'SCRIPT_INTEGRITY' });
    assert.deepEqual(fs.readdirSync(path.join(options.cacheDir, 'script-assets')), []);
  }
});

test('conflicting or truncated hashes and symlinked cached source cannot be evaluated', t => {
  const options = fixture(t), loader = createScriptAssets({ ...options, transport: () => bytes });
  assert.throws(() => loader.load({ url: newBase + 'entry.js', headers: { 'X-Gibbon-Hash': 'sha256=abc' } }), { code: 'SCRIPT_HASH_FORMAT' });
  assert.throws(() => loader.load({ url: newBase + 'entry.js', headers: [['x-gibbon-hash', 'sha256=' + digest(bytes)]], expectedSha256: '0'.repeat(64) }), { code: 'SCRIPT_HASH_FORMAT' });
  const result = loader.load({ url: newBase + 'entry.js' }), outside = path.join(options.root, 'outside.js'); save(outside, bytes); fs.unlinkSync(result.file); fs.symlinkSync(outside, result.file);
  assert.throws(() => loader.load({ url: newBase + 'entry.js' }), { code: 'UNSAFE_SCRIPT_FILE' });
});

test('production transport enforces TLS, no redirects and process bounds without using a shell', t => {
  const options = fixture(t), original = cp.execFileSync;
  try {
    cp.execFileSync = (command, args, settings) => {
      assert.equal(command, 'curl'); assert.equal(args[0], '-q'); assert.equal(args.includes('-L'), false); assert.equal(args.includes('-k'), false);
      assert.equal(args[args.indexOf('--proto') + 1], '=https'); assert.equal(args[args.indexOf('--max-redirs') + 1], '0');
      assert.equal(args[args.indexOf('--max-time') + 1], '2'); assert.equal(args[args.indexOf('--max-filesize') + 1], '128');
      assert.equal(settings.timeout, 3000); assert.equal(settings.maxBuffer, 132);
      return Buffer.concat([bytes, Buffer.from('\n200')]);
    };
    const loader = createScriptAssets({ ...options, timeoutMs: 2000, maxBytes: 128 });
    assert.equal(loader.load({ url: newBase + 'entry.js' }).code, bytes.toString());
    cp.execFileSync = () => Buffer.from('redirect\n302');
    assert.throws(() => loader.load({ url: newBase + 'redirect.js' }), { code: 'SCRIPT_DOWNLOAD' });
  } finally { cp.execFileSync = original; }
});
