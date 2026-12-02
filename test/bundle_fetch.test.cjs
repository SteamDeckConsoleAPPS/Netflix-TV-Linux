'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const source = Buffer.from('globalThis.fixture = true;');
function catalog() { return { schema: 'netflix-tv-bundle-v1', id: 'fixture-1', baseUrl: 'https://assets.nflxext.com/us/tvui/ql/20261127/54832/release/', entry: 'entry.js', files: [{ path: 'entry.js', bytes: source.length, sha256: crypto.createHash('sha256').update(source).digest('hex') }] }; }
test('release download verifies exact bytes and installs one complete release', async () => {
  const { fetchBundle } = await import('../scripts/fetch-bundle.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-fetch-'));
  try {
    const result = await fetchBundle(catalog(), dir, async (url, options) => { assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit'); return new Response(source); });
    assert.equal(result.fileCount, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(result.manifest), 'entry.js'), 'utf8'), source.toString());
    await assert.rejects(fetchBundle(catalog(), dir, () => { throw new Error('must not fetch'); }), /already exists/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('corrupt response cannot install a partial release', async () => {
  const { fetchBundle } = await import('../scripts/fetch-bundle.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-fetch-'));
  try { await assert.rejects(fetchBundle(catalog(), dir, async () => new Response(Buffer.from('corrupt'))), /digest/); assert.deepEqual(fs.readdirSync(dir), []); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('release catalogs reject traversal and untrusted executable origins', async () => {
  const { validateCatalog } = await import('../scripts/fetch-bundle.mjs');
  assert.throws(() => validateCatalog({ ...catalog(), baseUrl: 'https://example.com/release/' }));
  const c = catalog(); c.files[0].path = '../entry.js'; assert.throws(() => validateCatalog(c));
});
