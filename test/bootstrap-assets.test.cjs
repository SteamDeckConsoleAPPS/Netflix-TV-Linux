'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ensureAssets, download, verifyCrx, extractComponent: extractForPlatform, validateElf, validateMachO, routingPolicy, trustBundle, manifest } = require('../packaging/bootstrap-assets.cjs');
const extractComponent = (bytes, offset) => extractForPlatform(bytes, offset, 'linux');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function varint(value) { const result = []; do { result.push(value % 128 | (value > 127 ? 128 : 0)); value = Math.floor(value / 128); } while (value); return Buffer.from(result); }
const field = (number, value) => Buffer.concat([varint(number * 8 + 2), varint(value.length), value]);
function zip(entries) {
  const locals = [], directory = []; let offset = 0;
  for (const [name, value] of entries) {
    const file = Buffer.from(name), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt32LE(value.length, 18); local.writeUInt32LE(value.length, 22); local.writeUInt16LE(file.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt32LE(value.length, 20); central.writeUInt32LE(value.length, 24); central.writeUInt16LE(file.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, file, value); directory.push(central, file); offset += local.length + file.length + value.length;
  }
  const end = Buffer.alloc(22), d = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, d, end]);
}
function signedCrx(body) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = publicKey.export({ type: 'spki', format: 'der' }), id = crypto.createHash('sha256').update(key).digest().subarray(0, 16);
  const componentId = id.toString('hex').replace(/[0-9a-f]/g, c => 'abcdefghijklmnop'[parseInt(c, 16)]);
  const signed = field(1, id), size = Buffer.alloc(4); size.writeUInt32LE(signed.length);
  const data = Buffer.concat([Buffer.from('CRX3 SignedData\0'), size, signed, body]);
  const signature = crypto.sign('sha256', data, privateKey), header = Buffer.concat([field(2, Buffer.concat([field(1, key), field(2, signature)])), field(10000, signed)]);
  const prefix = Buffer.alloc(12); prefix.write('Cr24'); prefix.writeUInt32LE(3, 4); prefix.writeUInt32LE(header.length, 8);
  return { bytes: Buffer.concat([prefix, header, body]), componentId };
}
function elf() { const b = Buffer.alloc(64); Buffer.from('7f454c460201', 'hex').copy(b); b.writeUInt16LE(62, 18); return b; }
function entries() { return [['manifest.json', Buffer.from(JSON.stringify({ version: manifest.widevine.version, 'x-cdm-interface-versions': '10' }))], ['LICENSE', Buffer.from('Owned fixture license')], ['_platform_specific/linux_x64/libwidevinecdm.so', elf()]]; }

test('pinned downloads retain TLS, reject redirects and verify exact size and hash', async () => {
  const b = Buffer.from('owned synthetic setup content'), record = { url: 'https://assets.nflxext.com/owned-fixture.js', bytes: b.length, sha256: sha(b) };
  let options;
  assert.deepEqual(await download(record, async (_, o) => { options = o; return { ok: true, status: 200, body: [b.subarray(0, 3), b.subarray(3)] }; }), b);
  assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error'); assert.ok(options.signal);
  await assert.rejects(download({ ...record, url: 'http://assets.nflxext.com/owned-fixture.js' }), { code: 'SETUP_DOWNLOAD_INVALID' });
  await assert.rejects(download(record, async () => ({ ok: true, status: 200, body: [Buffer.concat([b, b])] })), { code: 'SETUP_INTEGRITY' });
  await assert.rejects(download({ ...record, sha256: 'a'.repeat(64) }, async () => ({ ok: true, status: 200, body: [b] })), { code: 'SETUP_INTEGRITY' });
});

test('CRX3 verifies developer identity and signed archive content', () => {
  const c = signedCrx(zip(entries())), parsed = verifyCrx(c.bytes, c.componentId);
  assert.equal(extractComponent(c.bytes, parsed.zipOffset).get('LICENSE').toString(), 'Owned fixture license');
  assert.throws(() => verifyCrx(c.bytes, manifest.widevine.componentId), { code: 'SETUP_CRX_SIGNATURE' });
  const changed = Buffer.from(c.bytes); changed[changed.length - 1] ^= 1;
  assert.throws(() => verifyCrx(changed, c.componentId), { code: 'SETUP_CRX_SIGNATURE' });
  assert.throws(() => verifyCrx(Buffer.from('not a component')), { code: 'SETUP_CRX_INVALID' });
});

test('component extraction rejects unsafe names, missing metadata and unsupported architecture', () => {
  for (const list of [[['../escape', Buffer.from('x')], ...entries()], entries().filter(([n]) => n !== 'manifest.json')]) {
    const b = zip(list); assert.throws(() => extractComponent(b, 0), { code: 'SETUP_ZIP_INVALID' });
  }
  const b = zip(entries().map(([n, v]) => [n, n === 'manifest.json' ? Buffer.from('{"version":"99","x-cdm-interface-versions":"11"}') : v]));
  assert.throws(() => extractComponent(b, 0), { code: 'SETUP_CDM_INVALID' });
  assert.throws(() => validateElf(Buffer.alloc(100)), { code: 'SETUP_CDM_INVALID' });
});

test('fresh routing policy is authored from public build metadata without captured identity or capability claims', () => {
  const p = routingPolicy(Buffer.from(`APP_VERSION:"UI-release-${manifest.buildId}-fixture",UI_VERSION:"fixture",STARTUP_KEY:"public-build-metadata"`));
  assert.deepEqual(p.uibootdata.nrdjs.config, {}); assert.deepEqual(p.uibootdata.nrdjs.inputs, {});
  assert.equal(p.uibootdata.tvui.hasIdentity, '');
  assert.deepEqual(JSON.parse(p.uibootdata.tvui.truthInputs), { abAllocations: {}, userSettings: {} });
  assert.equal(p.ui.url, 'https://secure.netflix.com/us/tvui/ql/20261127/54832/release/darwinBootstrap.js');
  assert.equal(p.ui.hashvalue, manifest.scripts[0].sha256);
  assert.equal(/NetflixId|customerGuid|accountOwnerGuid|is4K|device_type/.test(JSON.stringify(p)), false);
});

test('application trust combines the pinned public service root with readable system roots only', () => {
  const bytes = trustBundle(), text = bytes.toString('ascii');
  assert.equal(/PRIVATE KEY/.test(text), false);
  const pems = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  assert.ok(pems.length > 1);
  const subjects = pems.slice(-manifest.trust.length).map(pem => { const root = new crypto.X509Certificate(pem); assert.equal(root.ca, true); return root.subject; });
  assert.match(subjects[0], /CN=Netflix Partner Root/); assert.match(subjects[1], /Primary Certificate Authority \(2009\)/);
  for (const record of manifest.trust) {
    const bundled = fs.readFileSync(path.join(__dirname, '../packaging', record.file));
    assert.equal(sha(bundled), record.sha256);
  }
});

test('failed setup removes only staging and leaves existing assets untouched', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-setup-test-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destination = path.join(root, 'assets');
  await assert.rejects(ensureAssets({ destination, transport: async () => ({ ok: false, status: 404 }) }), { code: 'SETUP_DOWNLOAD_FAILED' });
  assert.deepEqual(fs.readdirSync(root), []);
  fs.mkdirSync(destination, { mode: 0o700 }); fs.writeFileSync(path.join(destination, 'keep'), 'owned');
  await assert.rejects(ensureAssets({ destination }), { code: 'SETUP_EXISTING_INVALID' });
  assert.equal(fs.readFileSync(path.join(destination, 'keep'), 'utf8'), 'owned');
});

test('setup rejects symlink destinations and incomplete completion markers', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-setup-test-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const real = path.join(root, 'real'); fs.mkdirSync(real, { mode: 0o700 });
  const link = path.join(root, 'link'); fs.symlinkSync(real, link);
  await assert.rejects(ensureAssets({ destination: link }), { code: 'SETUP_DESTINATION_UNSAFE' });
  fs.writeFileSync(path.join(real, 'setup-manifest.json'), JSON.stringify({ schemaVersion: 1, buildId: manifest.buildId, files: [] }), { mode: 0o600 });
  await assert.rejects(ensureAssets({ destination: real }), { code: 'SETUP_EXISTING_INVALID' });
});

 test('macOS component extraction requires ARM64 dylib and rejects ELF or Intel Mach-O', () => {
  const macho = Buffer.alloc(64); macho.writeUInt32LE(0xfeedfacf,0); macho.writeUInt32LE(0x0100000c,4); macho.writeUInt32LE(6,12);
  const list = entries().slice(0,2).concat([['_platform_specific/mac_arm64/libwidevinecdm.dylib',macho],['_platform_specific/mac_arm64/libwidevinecdm.dylib.sig',Buffer.from('fixture')]]);
  assert.ok(extractForPlatform(zip(list),0,'darwin').has('_platform_specific/mac_arm64/libwidevinecdm.dylib'));
  assert.throws(()=>validateMachO(elf()),{code:'SETUP_CDM_INVALID'});
  macho.writeUInt32LE(0x01000007,4);
  assert.throws(()=>extractForPlatform(zip(list),0,'darwin'),{code:'SETUP_CDM_INVALID'});
});
