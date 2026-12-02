'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { fail } = require('./errors.cjs');
const { ensurePrivateDirectory } = require('./paths.cjs');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const validBuild = value => /^\d{8}_\d{1,12}$/.test(value || '');
const relativeName = value => typeof value === 'string' && value.length < 512 && /^[A-Za-z0-9_.\/-]+\.js$/.test(value) && !value.startsWith('/') && value.split('/').every(part => part && part !== '.' && part !== '..');
const scriptHost = host => host === 'secure.netflix.com' || /(^|\.)nflxext\.com$/.test(host) || /(^|\.)nflxso\.net$/.test(host);

function officialScriptUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /\\/.test(value) || /\/(?:\.|%2e){1,2}(?:\/|\?|$)/i.test(value)) fail('SCRIPT_URL', 'Invalid script URL.');
  let url; try { url = new URL(value); } catch { fail('SCRIPT_URL', 'Invalid script URL.'); }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password || url.hash || !scriptHost(url.hostname) || !relativeName(url.pathname.slice(1))) fail('SCRIPT_URL', 'Only official HTTPS script origins and paths are allowed.');
  for (const key of url.searchParams.keys()) if (/^(?:authorization|password|passwd|cookie|netflixid|securenetflixid|access_token|refresh_token|id_token|auth_token)$/i.test(key)) fail('SCRIPT_URL', 'Credential-bearing script URLs are not accepted.');
  return url;
}

function digestValue(value) {
  if (typeof value !== 'string') fail('SCRIPT_HASH_FORMAT', 'Invalid SHA-256 digest.');
  if (/^[a-f\d]{64}$/i.test(value)) return value.toLowerCase();
  if (/^[A-Za-z\d+/]{43}=?$/.test(value)) {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length === 32 && bytes.toString('base64').replace(/=+$/, '') === value.replace(/=+$/, '')) return bytes.toString('hex');
  }
  fail('SCRIPT_HASH_FORMAT', 'SHA-256 must be a complete hex or base64 digest.');
}

function expectedDigest(headers, expectedSha256) {
  const found = [];
  const add = (name, value) => {
    if (/^(?:cookie|authorization|proxy-authorization)$/i.test(name)) fail('SCRIPT_HEADERS', 'Credentials are not accepted by the script downloader.');
    if (/^x-gibbon-hash$/i.test(name)) {
      const match = /^sha256=([^\s,;]+)$/i.exec(String(value).trim());
      if (!match) fail('SCRIPT_HASH_FORMAT', 'Unsupported script hash header.');
      found.push(digestValue(match[1]));
    }
  };
  if (Array.isArray(headers)) for (const header of headers) {
    if (typeof header === 'string') { const split = header.indexOf(':'); if (split > 0) add(header.slice(0, split).trim(), header.slice(split + 1).trim()); }
    else if (Array.isArray(header) && header.length === 2) add(String(header[0]), header[1]);
    else if (header && typeof header === 'object' && typeof header.name === 'string') add(header.name, header.value);
  }
  else if (headers && typeof headers === 'object') for (const [name, value] of Object.entries(headers)) add(name, value);
  if (expectedSha256 !== undefined) found.push(digestValue(expectedSha256));
  if (new Set(found).size > 1) fail('SCRIPT_HASH_FORMAT', 'Conflicting script digests.');
  return found[0] || null;
}

function readRegular(file, maxBytes) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > maxBytes || (stat.mode & 0o022) || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_SCRIPT_FILE', 'Script assets must be bounded, owned regular files.');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const after = fs.fstatSync(fd);
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size) fail('SCRIPT_CHANGED', 'Script changed while opening.');
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== stat.size) fail('SCRIPT_CHANGED', 'Script changed while reading.');
    return bytes;
  } finally { fs.closeSync(fd); }
}

function syncDownload({ url, timeoutMs, maxBytes, caFile }) {
  // -q must be first: caller curl configuration cannot disable TLS or inject credentials.
  const args = ['-q', '--fail', '--silent', '--show-error', '--proto', '=https', '--max-redirs', '0', '--connect-timeout', String(Math.min(5, timeoutMs / 1000)), '--max-time', String(timeoutMs / 1000), '--max-filesize', String(maxBytes), '--write-out', '\n%{http_code}', '--url', url];
  if (caFile) args.push('--cacert', caFile);
  let output;
  try { output = cp.execFileSync('curl', args, { timeout: timeoutMs + 1000, maxBuffer: maxBytes + 4, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch { fail('SCRIPT_DOWNLOAD', 'Script download exceeded its bounds or failed.'); }
  if (output.length < 4 || output.subarray(-4).toString('ascii') !== '\n200') fail('SCRIPT_DOWNLOAD', 'Script origin did not return HTTP 200.');
  return output.subarray(0, -4);
}

function privateChild(root, names) {
  let current = root;
  for (const name of names) {
    current = path.join(current, name);
    try { fs.mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_SCRIPT_DIRECTORY', 'Script cache directories must be owned and cannot be symlinks.');
    fs.chmodSync(current, 0o700);
  }
  return current;
}

function createScriptAssets({ assetsDir, cacheDir, defaultBuild, defaultBaseUrl, caFile, transport = syncDownload, timeoutMs = 15000, maxBytes = 16 * 1024 * 1024 } = {}) {
  if (!path.isAbsolute(assetsDir || '') || !path.isAbsolute(cacheDir || '') || !validBuild(defaultBuild) || typeof transport !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 32 * 1024 * 1024) fail('SCRIPT_OPTIONS', 'Explicit asset paths, build and bounded download settings are required.');
  if (caFile && (!path.isAbsolute(caFile) || !fs.statSync(caFile).isFile())) fail('SCRIPT_OPTIONS', 'CA file must be an absolute regular file.');
  const assetsRoot = fs.realpathSync(assetsDir);
  const cacheRoot = fs.realpathSync(ensurePrivateDirectory(path.join(cacheDir, 'script-assets')));
  const defaultBase = defaultBaseUrl || 'https://secure.netflix.com/us/tvui/ql/' + defaultBuild.replace('_', '/') + '/release/';
  const base = officialScriptUrl(new URL('placeholder.js', defaultBase).href);
  const baseParts = /^\/us\/tvui\/ql\/(\d{8})\/(\d{1,12})\/release(?:_[A-Za-z\d-]+)?\/placeholder\.js$/.exec(base.pathname);
  if (!baseParts || baseParts[1] + '_' + baseParts[2] !== defaultBuild || new URL(defaultBase).search || new URL(defaultBase).hash || !defaultBase.endsWith('/')) fail('SCRIPT_OPTIONS', 'Default base must match its official TV release build.');

  function resolve({ filename, url } = {}) {
    const explicit = url !== undefined && url !== null && url !== '';
    if (!explicit && !relativeName(filename)) fail('SCRIPT_NAME', 'Relative script name leaves its release.');
    const target = officialScriptUrl(explicit ? url : new URL(filename, defaultBase).href);
    const match = /^\/us\/tvui\/(ql|aui)\/(\d{8})(?:\/|_)(\d{1,12})\/(release(?:_[A-Za-z\d-]+)?)\/(.+\.js)$/.exec(target.pathname);
    const build = match ? match[2] + '_' + match[3] : null, release = match ? match[4] : null, kind = match ? match[1] : 'external';
    const name = match ? match[5] : path.posix.basename(target.pathname);
    const urlHash = sha256(target.href), group = match ? [kind, build, release] : ['external'];
    const releaseDirectory = path.join(cacheRoot, ...group);
    return Object.freeze({ url: target.href, urlHash, build, release, kind, name, releaseDirectory, directory: path.join(releaseDirectory, urlHash), file: path.join(releaseDirectory, urlHash, 'source.js') });
  }

  function legacyFiles(asset) {
    const result = [];
    if (asset.kind === 'ql') result.push(path.join(assetsRoot, 'tvui/apps/gibbontvui', asset.build, asset.release, asset.name));
    const defaultRel = path.join(assetsRoot, 'tvui/apps/gibbontvui', defaultBuild, 'release');
    const target = new URL(asset.url), oldNames = [asset.url.replace(/^https?:\/\//, ''), target.pathname + target.search];
    for (const oldName of oldNames) result.push(path.join(defaultRel, 'ext', oldName.replace(/[^A-Za-z0-9._-]/g, '_').slice(-150)));
    result.push(path.join(defaultRel, 'ext', 'ui_' + crypto.createHash('sha1').update(target.origin + target.pathname).digest('hex').slice(0, 12) + '.js'));
    return [...new Set(result)];
  }

  function checkedBytes(bytes, expected) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes) fail('SCRIPT_SIZE', 'Script exceeds its response limit or is empty.');
    const hash = sha256(bytes);
    if (expected && hash !== expected) fail('SCRIPT_INTEGRITY', 'Script does not match the required SHA-256 digest.');
    let code; try { code = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('SCRIPT_ENCODING', 'Script is not valid UTF-8.'); }
    return { code, sha256: hash };
  }

  function cached(asset, expected) {
    const stat = fs.lstatSync(asset.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('UNSAFE_SCRIPT_DIRECTORY', 'Script cache entry is not a regular directory.');
    const record = JSON.parse(readRegular(path.join(asset.directory, 'asset.json'), 4096).toString('utf8'));
    const bytes = readRegular(asset.file, maxBytes), result = checkedBytes(bytes, expected);
    if (record.schema !== 'netflix-script-asset-v1' || record.urlSha256 !== asset.urlHash || record.bytes !== bytes.length || record.sha256 !== result.sha256) fail('SCRIPT_INTEGRITY', 'Cached script differs from its recorded bytes.');
    return { ...asset, ...result, hashVerified: Boolean(expected) };
  }

  function load({ filename, url, headers, expectedSha256 } = {}) {
    const expected = expectedDigest(headers, expectedSha256), asset = resolve({ filename, url });
    if (fs.existsSync(asset.directory)) return cached(asset, expected);
    let bytes;
    for (const candidate of legacyFiles(asset)) {
      if (!fs.existsSync(candidate)) continue;
      if (!fs.realpathSync(candidate).startsWith(assetsRoot + path.sep)) fail('UNSAFE_SCRIPT_FILE', 'Legacy script leaves the owned asset tree.');
      bytes = readRegular(candidate, maxBytes); checkedBytes(bytes, expected); break;
    }
    if (!bytes) {
      try { bytes = transport({ url: asset.url, timeoutMs, maxBytes, caFile }); }
      catch { fail('SCRIPT_DOWNLOAD', 'Bounded script download failed.'); }
    }
    const result = checkedBytes(bytes, expected);
    const parent = privateChild(cacheRoot, asset.kind === 'external' ? ['external'] : [asset.kind, asset.build, asset.release]);
    const staging = fs.mkdtempSync(path.join(parent, '.stage-'));
    try {
      fs.writeFileSync(path.join(staging, 'source.js'), bytes, { flag: 'wx', mode: 0o600 });
      const record = { schema: 'netflix-script-asset-v1', urlSha256: asset.urlHash, sha256: result.sha256, bytes: bytes.length, build: asset.build, release: asset.release, kind: asset.kind };
      fs.writeFileSync(path.join(staging, 'asset.json'), JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(staging, asset.directory);
    } catch (error) { fs.rmSync(staging, { recursive: true, force: true }); throw error; }
    return { ...asset, ...result, hashVerified: Boolean(expected) };
  }
  return Object.freeze({ resolve, load });
}

module.exports = { createScriptAssets, expectedDigest, officialScriptUrl };
