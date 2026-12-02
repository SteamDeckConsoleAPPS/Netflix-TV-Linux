'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fail } = require('./errors.cjs');
const HOSTS = new Set(['secure.netflix.com', 'assets.nflxext.com']);
function relativeScript(name) { return typeof name === 'string' && name.length < 240 && /^[a-zA-Z0-9_.\/-]+\.js$/.test(name) && !name.startsWith('/') && !name.split('/').some(x => !x || x === '.' || x === '..'); }
function readOwnedRegular(file, maxBytes) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o022)) fail('UNSAFE_BUNDLE_FILE', 'Bundle files must be owned regular files without group/other write permission.');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { const after = fs.fstatSync(descriptor); if (after.dev !== stat.dev || after.ino !== stat.ino) fail('BUNDLE_CHANGED', 'Bundle file changed while opening.'); return fs.readFileSync(descriptor); } finally { fs.closeSync(descriptor); }
}
class VerifiedBundle {
  constructor(manifestFile) {
    const manifestBytes = readOwnedRegular(manifestFile, 1024 * 1024);
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    if (manifest.schema !== 'netflix-tv-bundle-v1' || typeof manifest.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(manifest.id)) fail('INVALID_BUNDLE', 'Invalid bundle schema or identity.');
    let base; try { base = new URL(manifest.baseUrl); } catch { fail('INVALID_BUNDLE', 'Invalid bundle base URL.'); }
    if (base.protocol !== 'https:' || !HOSTS.has(base.hostname) || base.port || base.username || base.password || base.search || base.hash || !base.pathname.endsWith('/release/')) fail('INVALID_BUNDLE', 'Bundle base must be an official HTTPS release directory.');
    if (!relativeScript(manifest.entry) || !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 512) fail('INVALID_BUNDLE', 'Invalid entry or file list.');
    const root = path.dirname(fs.realpathSync(manifestFile));
    this.id = manifest.id; this.entry = manifest.entry; this.baseUrl = base.href; this.files = new Map(); this.totalBytes = 0;
    for (const record of manifest.files) {
      if (!record || !relativeScript(record.path) || !/^[a-f0-9]{64}$/.test(record.sha256) || this.files.has(record.path)) fail('INVALID_BUNDLE', 'Invalid or duplicate file record.');
      const absolute = path.join(root, record.path);
      if (!fs.realpathSync(absolute).startsWith(root + path.sep)) fail('UNSAFE_BUNDLE_FILE', 'Bundle path leaves its directory.');
      const bytes = readOwnedRegular(absolute, 16 * 1024 * 1024);
      this.totalBytes += bytes.length;
      if (this.totalBytes > 128 * 1024 * 1024 || (record.bytes !== undefined && record.bytes !== bytes.length) || crypto.createHash('sha256').update(bytes).digest('hex') !== record.sha256) fail('BUNDLE_INTEGRITY', 'Bundle file integrity check failed.');
      this.files.set(record.path, bytes.toString('utf8'));
    }
    if (!this.files.has(this.entry)) fail('INVALID_BUNDLE', 'Entry is not in the verified file set.');
    this.manifestSha256 = crypto.createHash('sha256').update(manifestBytes).digest('hex');
  }
  resolve(request) {
    let url; try { url = new URL(request, this.baseUrl); } catch { fail('SCRIPT_NOT_VERIFIED', 'Invalid script URL.'); }
    if (!url.href.startsWith(this.baseUrl) || url.search || url.hash) fail('SCRIPT_NOT_VERIFIED', 'Script is outside the selected release.');
    const name = decodeURIComponent(url.href.slice(this.baseUrl.length));
    if (!this.files.has(name)) fail('SCRIPT_NOT_VERIFIED', 'Requested script is not in the verified bundle.');
    return { name, code: this.files.get(name), url: url.href };
  }
  summary() { return { id: this.id, entry: this.entry, fileCount: this.files.size, bytes: this.totalBytes, manifestSha256: this.manifestSha256 }; }
}
module.exports = { VerifiedBundle, relativeScript };
