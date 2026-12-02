'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { ensurePrivateDirectory } = require('./paths.cjs');
const { fail } = require('./errors.cjs');
class SessionStore {
  constructor(directory) { this.directory = ensurePrivateDirectory(directory); this.file = path.join(directory, 'state.json'); }
  read() {
    if (!fs.existsSync(this.file)) return {};
    const stat = fs.lstatSync(this.file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077 || stat.size > 1024 * 1024 || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_SESSION', 'Local session state has unsafe permissions.');
    return JSON.parse(fs.readFileSync(this.file, 'utf8'));
  }
  write(value) {
    const encoded = JSON.stringify(value);
    if (Buffer.byteLength(encoded) > 1024 * 1024) fail('SESSION_LIMIT', 'Session state exceeds limit.');
    const temporary = path.join(this.directory, `.state-${process.pid}-${require('node:crypto').randomBytes(8).toString('hex')}`);
    fs.writeFileSync(temporary, encoded, { mode: 0o600, flag: 'wx' });
    try { fs.renameSync(temporary, this.file); } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
}
module.exports = { SessionStore };
