'use strict';
// First-run acquisition only. No account files, browser profiles or TV binaries
// are read. External scripts and the CDM never become part of the AppImage.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const manifest = require('./bootstrap-manifest.json');
const { readUiBuildMetadata } = require('../src/core/ui-build-metadata.cjs');
const BUILD = manifest.buildId;
const MAC = process.platform === 'darwin';
const CDM_FILE = MAC ? 'libwidevinecdm.dylib' : 'libwidevinecdm.so';
const CDM_ENTRY = `_platform_specific/${MAC ? 'mac_arm64' : 'linux_x64'}/${CDM_FILE}`;
const CDM_RECORD = MAC ? manifest.widevineMacArm64 : manifest.widevine;
function validateCdm(bytes) { return MAC ? validateMachO(bytes) : validateElf(bytes); }
function validateMachO(bytes) {
  if (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== 0x0100000c || bytes.readUInt32LE(12) !== 6)
    throw error('SETUP_CDM_INVALID', 'A macOS ARM64 Mach-O Widevine dylib is required.');
}

const RELATIVE_RELEASE = `tvui/apps/gibbontvui/${BUILD}/release`;
const NONMEMBER = 'https://secure.netflix.com/us/tvui/aui/20261104_53793/release/auiStartup.js?noMemberTarget=true&dt=1';
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const error = (code, message) => Object.assign(new Error(message), { code });
function regular(file, maximum) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size < 1 || st.size > maximum) throw error('SETUP_SOURCE_UNSAFE', 'Setup requires a bounded regular file.');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const now = fs.fstatSync(fd);
    if (now.dev !== st.dev || now.ino !== st.ino || now.size !== st.size) throw error('SETUP_SOURCE_CHANGED', 'The selected setup file changed.');
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== now.size) throw error('SETUP_SOURCE_CHANGED', 'The selected setup file changed.');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(directory);
  if (!st.isDirectory() || st.isSymbolicLink() || process.getuid && st.uid !== process.getuid()) throw error('SETUP_DESTINATION_UNSAFE', 'Setup storage must be an owned directory.');
  fs.chmodSync(directory, 0o700);
}
function save(root, relative, bytes) {
  if (!relative || path.isAbsolute(relative) || relative.split('/').some(x => !x || x === '.' || x === '..')) throw error('SETUP_PATH_INVALID', 'Invalid setup path.');
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
}
async function download(record, transport = fetch) {
  const url = new URL(record.url);
  if (url.protocol !== 'https:' || !['assets.nflxext.com', 'occ.a.nflxso.net', 'dl.google.com'].includes(url.hostname) || url.username || url.password || url.port || url.search || url.hash || !Number.isSafeInteger(record.bytes) || record.bytes < 1 || record.bytes > 32 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(record.sha256)) throw error('SETUP_DOWNLOAD_INVALID', 'Invalid pinned download.');
  let response;
  try { response = await transport(record.url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30000) }); }
  catch { throw error('SETUP_DOWNLOAD_FAILED', 'An official setup download failed. Check your connection and retry.'); }
  if (!response.ok || response.status !== 200 || !response.body) throw error('SETUP_DOWNLOAD_FAILED', 'The pinned official download is unavailable. An application update may be needed.');
  const chunks = []; let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > record.bytes) throw error('SETUP_INTEGRITY', 'The official download exceeded its pinned size.');
      chunks.push(Buffer.from(chunk));
    }
  } catch (e) { if (e.code === 'SETUP_INTEGRITY') throw e; throw error('SETUP_DOWNLOAD_FAILED', 'The setup download was interrupted. Retry setup.'); }
  const bytes = Buffer.concat(chunks);
  if (size !== record.bytes || hash(bytes) !== record.sha256) throw error('SETUP_INTEGRITY', 'An official download did not match its pinned SHA-256. No update was installed.');
  return bytes;
}

// The small protobuf subset in CRX3 headers is parsed without executing content.
function proto(bytes) {
  const fields = new Map(); let position = 0;
  function number() {
    let value = 0, multiplier = 1;
    for (let i = 0; i < 5; i++) {
      if (position >= bytes.length) throw error('SETUP_CRX_INVALID', 'Invalid CRX3 header.');
      const b = bytes[position++]; value += (b & 127) * multiplier;
      if (!(b & 128)) return value;
      multiplier *= 128;
    }
    throw error('SETUP_CRX_INVALID', 'Invalid CRX3 integer.');
  }
  while (position < bytes.length) {
    const tag = number(), field = Math.floor(tag / 8), type = tag & 7;
    if (!field) throw error('SETUP_CRX_INVALID', 'Invalid CRX3 field.');
    if (type === 0) { number(); continue; }
    if (type === 1 || type === 5) { position += type === 1 ? 8 : 4; if (position > bytes.length) throw error('SETUP_CRX_INVALID', 'Truncated CRX3 field.'); continue; }
    if (type !== 2) throw error('SETUP_CRX_INVALID', 'Unsupported CRX3 field.');
    const length = number();
    if (length > bytes.length - position) throw error('SETUP_CRX_INVALID', 'Truncated CRX3 field.');
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push(bytes.subarray(position, position + length)); position += length;
  }
  return fields;
}
function verifyCrx(bytes, componentId = manifest.widevine.componentId) {
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'Cr24' || bytes.readUInt32LE(4) !== 3) throw error('SETUP_CRX_INVALID', 'Expected a CRX3 component.');
  const length = bytes.readUInt32LE(8), offset = 12 + length;
  if (length > 1024 * 1024 || offset >= bytes.length) throw error('SETUP_CRX_INVALID', 'Invalid CRX3 header size.');
  const fields = proto(bytes.subarray(12, offset)), signed = fields.get(10000);
  if (signed?.length !== 1) throw error('SETUP_CRX_INVALID', 'Missing CRX3 signed metadata.');
  const ids = proto(signed[0]).get(1), expectedId = Buffer.from([...componentId].map(c => 'abcdefghijklmnop'.indexOf(c).toString(16)).join(''), 'hex');
  if (!/^[a-p]{32}$/.test(componentId) || ids?.length !== 1 || !ids[0].equals(expectedId)) throw error('SETUP_CRX_SIGNATURE', 'The component identity did not match Widevine.');
  const size = Buffer.alloc(4); size.writeUInt32LE(signed[0].length);
  const prefix = Buffer.concat([Buffer.from('CRX3 SignedData\0'), size, signed[0]]);
  let verified = false;
  for (const proof of [...fields.get(2) || [], ...fields.get(3) || []]) {
    const p = proto(proof), keys = p.get(1), signatures = p.get(2);
    if (keys?.length !== 1 || signatures?.length !== 1) continue;
    if (!crypto.createHash('sha256').update(keys[0]).digest().subarray(0, 16).equals(expectedId)) continue;
    try {
      const verifier = crypto.createVerify('sha256'); verifier.update(prefix); verifier.update(bytes.subarray(offset));
      if (verifier.verify({ key: keys[0], format: 'der', type: 'spki' }, signatures[0])) verified = true;
    } catch {}
  }
  if (!verified) throw error('SETUP_CRX_SIGNATURE', 'The Widevine developer signature did not verify.');
  return { zipOffset: offset };
}
function extractComponent(bytes, zipOffset, platform = process.platform) {
  const mac = platform === 'darwin';
  const CDM_ENTRY = mac ? '_platform_specific/mac_arm64/libwidevinecdm.dylib' : '_platform_specific/linux_x64/libwidevinecdm.so';
  const CDM_RECORD = mac ? manifest.widevineMacArm64 : manifest.widevine;
  const selected = new Map(), wanted = new Map([
    ['manifest.json', 65536], ['LICENSE', 256 * 1024], [CDM_ENTRY, 64 * 1024 * 1024], [CDM_ENTRY + '.sig', 65536]
  ]);
  let end = -1;
  for (let p = bytes.length - 22; p >= Math.max(zipOffset, bytes.length - 65557); p--) if (bytes.readUInt32LE(p) === 0x06054b50 && p + 22 + bytes.readUInt16LE(p + 20) === bytes.length) { end = p; break; }
  if (end < 0 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) throw error('SETUP_ZIP_INVALID', 'Invalid component ZIP directory.');
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12), directory = zipOffset + bytes.readUInt32LE(end + 16);
  if (count > 64 || directory < zipOffset || directory + directorySize !== end) throw error('SETUP_ZIP_INVALID', 'Unsupported component ZIP bounds.');
  let position = directory;
  for (let i = 0; i < count; i++) {
    if (position + 46 > end || bytes.readUInt32LE(position) !== 0x02014b50) throw error('SETUP_ZIP_INVALID', 'Invalid component ZIP entry.');
    const flags = bytes.readUInt16LE(position + 8), method = bytes.readUInt16LE(position + 10), compressed = bytes.readUInt32LE(position + 20), size = bytes.readUInt32LE(position + 24);
    const nameSize = bytes.readUInt16LE(position + 28), extraSize = bytes.readUInt16LE(position + 30), commentSize = bytes.readUInt16LE(position + 32);
    const entryEnd = position + 46 + nameSize + extraSize + commentSize, local = zipOffset + bytes.readUInt32LE(position + 42), mode = bytes.readUInt32LE(position + 38) >>> 16;
    if (entryEnd > end) throw error('SETUP_ZIP_INVALID', 'Invalid component ZIP entry size.');
    const name = bytes.toString('utf8', position + 46, position + 46 + nameSize);
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').some(p => p === '.' || p === '..') || (mode & 0xf000) === 0xa000 || flags & 1) throw error('SETUP_ZIP_INVALID', 'Unsafe component ZIP entry.');
    position = entryEnd;
    if (!wanted.has(name)) continue;
    if (selected.has(name) || size < 1 || size > wanted.get(name) || local < zipOffset || local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50) throw error('SETUP_ZIP_INVALID', 'Invalid required component entry.');
    const localNameSize = bytes.readUInt16LE(local + 26), start = local + 30 + localNameSize + bytes.readUInt16LE(local + 28);
    if (bytes.toString('utf8', local + 30, local + 30 + localNameSize) !== name || start + compressed > directory || ![0, 8].includes(method)) throw error('SETUP_ZIP_INVALID', 'Invalid required component data.');
    let value;
    try { value = method === 0 ? bytes.subarray(start, start + compressed) : zlib.inflateRawSync(bytes.subarray(start, start + compressed), { maxOutputLength: wanted.get(name) }); }
    catch { throw error('SETUP_ZIP_INVALID', 'The component archive could not be decoded.'); }
    if (value.length !== size) throw error('SETUP_ZIP_INVALID', 'Invalid decoded component size.');
    selected.set(name, value);
  }
  if (position !== end || !selected.has('manifest.json') || !selected.has(CDM_ENTRY)) throw error('SETUP_ZIP_INVALID', 'Required Widevine files are missing.');
  if (mac && !selected.has(CDM_ENTRY + '.sig')) throw error('SETUP_CDM_INVALID', 'The macOS CDM signature is missing.');
  let metadata;
  try { metadata = JSON.parse(selected.get('manifest.json').toString('utf8')); } catch { throw error('SETUP_CDM_INVALID', 'Invalid Widevine component metadata.'); }
  if (metadata.version !== CDM_RECORD.version || !String(metadata['x-cdm-interface-versions']).split(',').includes('10')) throw error('SETUP_CDM_INVALID', 'The component does not declare the supported CDM10 interface.');
  (mac ? validateMachO : validateElf)(selected.get(CDM_ENTRY));
  return selected;
}
function validateElf(bytes) {
  if (bytes.length < 64 || bytes.toString('hex', 0, 6) !== '7f454c460201' || bytes.readUInt16LE(18) !== 62) throw error('SETUP_CDM_INVALID', 'A Linux x86_64 Widevine library is required.');
}
function browserCdm() {
  if (MAC) return undefined;
  const choices = ['/opt/google/chrome/WidevineCdm/_platform_specific/linux_x64/libwidevinecdm.so', '/opt/google/chrome-beta/WidevineCdm/_platform_specific/linux_x64/libwidevinecdm.so'];
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  for (const browser of ['google-chrome', 'chromium', 'BraveSoftware/Brave-Browser']) {
    const root = path.join(config, browser, 'WidevineCdm');
    try { for (const version of fs.readdirSync(root).filter(v => /^\d+\.\d+\.\d+\.\d+$/.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) choices.push(path.join(root, version, CDM_ENTRY)); } catch {}
  }
  return choices.find(file => { try { const s = fs.lstatSync(file); return s.isFile() && !s.isSymbolicLink(); } catch { return false; } });
}
function routingPolicy(bootstrap) {
  const metadata = readUiBuildMetadata(bootstrap.toString('utf8'), BUILD), main = manifest.scripts[0], nrdjs = manifest.scripts.find(x => x.kind === 'nrdjs');
  // Authored routing metadata: deliberately excludes captured account/device
  // inputs, experiment allocations, country overrides and streaming claims.
  return { ui: { hashalgorithm: 'sha256', hashvalue: main.sha256, url: main.url.replace('assets.nflxext.com', 'secure.netflix.com') }, uibootdata: {
    nrdjs: { url: nrdjs.url, urls: [nrdjs.url], hash: nrdjs.sha256, config: {}, inputs: {} },
    // The audited client validates both containers even before sign-in. Empty
    // objects satisfy its schema without copying experiments or account data.
    tvui: { cdnHostName: 'assets.nflxext.com', hasIdentity: '', truthInputs: JSON.stringify({ abAllocations: {}, userSettings: {} }), tvuiData: JSON.stringify({ env: metadata }) }
  } };
}
function scriptPath(record) { return record.kind ? `bootstrap/${record.name}` : `${RELATIVE_RELEASE}/${record.name}`; }
function trustBundle() {
  const extra = manifest.trust.map(record => {
    const bytes = regular(path.join(__dirname, record.file), record.bytes);
    if (bytes.length !== record.bytes || hash(bytes) !== record.sha256) throw error('SETUP_TRUST_INVALID', 'A bundled public service certificate changed.');
    let cert;
    try { cert = new crypto.X509Certificate(bytes); } catch { throw error('SETUP_TRUST_INVALID', 'A bundled service certificate is invalid.'); }
    if (!cert.ca || /PRIVATE KEY/.test(bytes.toString('ascii'))) throw error('SETUP_TRUST_INVALID', 'A public CA certificate is required.');
    return bytes;
  });
  // These are public trust anchors only. The generated bundle is private and
  // applied only to this application's TLS clients, never to the OS/browser.
  const candidates = [...new Set([process.env.SSL_CERT_FILE, process.env.CURL_CA_BUNDLE, '/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/ca-bundle.pem', '/etc/ssl/cert.pem'].filter(Boolean))];
  let system;
  for (const file of candidates) {
    try {
      const bytes = regular(file, 4 * 1024 * 1024), text = bytes.toString('ascii');
      if (/PRIVATE KEY/.test(text)) continue;
      const certificates = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
      if (!certificates?.length || certificates.length > 1024) continue;
      for (const pem of certificates) new crypto.X509Certificate(pem);
      system = bytes; break;
    } catch {}
  }
  if (!system) throw error('SETUP_TRUST_UNAVAILABLE', 'A readable system public CA bundle is required. Install your distribution’s ca-certificates package and retry.');
  return Buffer.concat([system, Buffer.from('\n'), ...extra.map(bytes => Buffer.concat([bytes, Buffer.from('\n')]))]);
}
function aliases(write, record, bytes) {
  if (!record.kind) return;
  const urls = record.kind === 'aui' ? [NONMEMBER, NONMEMBER.replace('secure.netflix.com', 'assets.nflxext.com')] : [record.url];
  for (const value of urls) {
    const url = new URL(value), key = crypto.createHash('sha1').update(url.origin + url.pathname).digest('hex').slice(0, 12);
    write(`${RELATIVE_RELEASE}/ext/ui_${key}.js`, bytes);
  }
}
function existingAssets(destination) {
  const st = fs.lstatSync(destination);
  if (!st.isDirectory() || st.isSymbolicLink() || process.getuid && st.uid !== process.getuid() || st.mode & 0o077) throw error('SETUP_DESTINATION_UNSAFE', 'Existing setup assets must be private and owned.');
  let saved;
  try { saved = JSON.parse(regular(path.join(destination, 'setup-manifest.json'), 65536)); } catch { throw error('SETUP_EXISTING_INVALID', 'Existing setup assets were left unchanged. Choose a new asset directory.'); }
  if (saved.schemaVersion !== 1 || saved.buildId !== BUILD || !Array.isArray(saved.files) || saved.files.length < 10 || saved.files.length > 32) throw error('SETUP_EXISTING_INVALID', 'Existing setup metadata is invalid.');
  const required = new Map(manifest.scripts.map(record => [scriptPath(record), record]));
  for (const name of ['boot/upgrade_policy.json', 'boot/nonmember_policy.txt', 'cdm/' + CDM_FILE, 'trust/ca.pem', 'NOTICE.txt']) required.set(name, null);
  const seen = new Set();
  for (const f of saved.files) {
    if (!f.path || path.isAbsolute(f.path) || f.path.includes('\\') || f.path.split('/').some(x => !x || x === '.' || x === '..') || seen.has(f.path) || !Number.isSafeInteger(f.bytes) || f.bytes < 1 || f.bytes > 64 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(f.sha256)) throw error('SETUP_EXISTING_INVALID', 'Existing setup metadata is invalid.');
    seen.add(f.path);
    const pinned = required.get(f.path);
    if (pinned && (pinned.bytes !== f.bytes || pinned.sha256 !== f.sha256)) throw error('SETUP_EXISTING_INVALID', 'Existing scripts differ from this setup release.');
    const data = regular(path.join(destination, f.path), f.bytes);
    if (data.length !== f.bytes || hash(data) !== f.sha256) throw error('SETUP_EXISTING_INVALID', 'Existing setup assets changed. They were left untouched.');
  }
  if ([...required.keys()].some(name => !seen.has(name))) throw error('SETUP_EXISTING_INVALID', 'Existing setup assets are incomplete.');
  validateCdm(regular(path.join(destination, 'cdm/' + CDM_FILE), 64 * 1024 * 1024));
  return { assetsDir: destination, buildId: BUILD, caFile: path.join(destination, 'trust/ca.pem') };
}
async function ensureAssets({ destination, progress = () => {}, cdmSource, transport = fetch } = {}) {
  if (!((process.platform === 'linux' && process.arch === 'x64') || (MAC && process.arch === 'arm64'))) throw error('SETUP_ARCHITECTURE', 'This package supports Linux x86_64 and macOS ARM64; use a native runtime.');
  destination = path.resolve(destination || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'netflix-tv/assets/appimage-' + BUILD));
  let exists = false;
  try { fs.lstatSync(destination); exists = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (exists) return existingAssets(destination);
  privateDirectory(path.dirname(destination));
  const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.setup-'));
  try {
    const files = [];
    const write = (relative, bytes) => { save(staging, relative, bytes); files.push({ path: relative, bytes: bytes.length, sha256: hash(bytes) }); };
    let bootstrap;
    for (let i = 0; i < manifest.scripts.length; i++) {
      const record = manifest.scripts[i]; progress(`Downloading TV interface ${i + 1}/${manifest.scripts.length}…`);
      const bytes = await download(record, transport); write(scriptPath(record), bytes); aliases(write, record, bytes);
      if (record.name === 'darwinBootstrap.js') bootstrap = bytes;
    }
    write('boot/upgrade_policy.json', Buffer.from(JSON.stringify(routingPolicy(bootstrap)) + '\n'));
    write('boot/nonmember_policy.txt', Buffer.from(NONMEMBER));
    write('trust/ca.pem', trustBundle());
    const source = cdmSource || browserCdm();
    if (source) {
      progress('Importing your installed Widevine component…');
      const bytes = regular(path.resolve(source), 64 * 1024 * 1024); validateCdm(bytes); write('cdm/' + CDM_FILE, bytes);
      const license = path.resolve(source, '../../../LICENSE');
      if (fs.existsSync(license)) write('cdm/LICENSE', regular(license, 256 * 1024));
    } else {
      progress('Downloading the Google Widevine component…');
      const bytes = await download(CDM_RECORD, transport), parsed = verifyCrx(bytes), component = extractComponent(bytes, parsed.zipOffset);
      write('cdm/' + CDM_FILE, component.get(CDM_ENTRY));
      if (component.has(CDM_ENTRY + '.sig')) write('cdm/' + CDM_FILE + '.sig', component.get(CDM_ENTRY + '.sig'));
      write('cdm/manifest.json', component.get('manifest.json'));
      if (component.has('LICENSE')) write('cdm/LICENSE', component.get('LICENSE'));
    }
    write('NOTICE.txt', Buffer.from('The Netflix TV scripts were downloaded directly from official Netflix origins. Widevine is a Google component imported from your browser or obtained directly from Google. Their owners retain all rights. These external files are stored only in your private application data directory. No browser cookies or account state were imported.\n'));
    save(staging, 'setup-manifest.json', Buffer.from(JSON.stringify({ schemaVersion: 1, buildId: BUILD, files }, null, 2) + '\n'));
    fs.renameSync(staging, destination); progress('Setup complete.');
    return { assetsDir: destination, buildId: BUILD, caFile: path.join(destination, 'trust/ca.pem') };
  } catch (e) { fs.rmSync(staging, { recursive: true, force: true }); throw e; }
}
module.exports = { ensureAssets, download, verifyCrx, extractComponent, validateElf, validateMachO, routingPolicy, trustBundle, manifest };
