"use strict";
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
// Never signal a PID from a stale file unless its owner and executable match.
function isOwnedProcess(pid, executable, platform = process.platform) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || !executable) return false;
  try {
    if (platform === 'darwin') {
      const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'uid=', '-o', 'comm='], { encoding: 'utf8', timeout: 1000, maxBuffer: 8192 });
      const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(result.stdout || '');
      return result.status === 0 && !!match && Number(match[1]) === process.getuid() && fs.realpathSync(match[2]) === fs.realpathSync(executable);
    }
    const root = '/proc/' + pid;
    return fs.statSync(root).uid === process.getuid() && fs.readlinkSync(root + '/exe') === executable;
  } catch { return false; }
}
module.exports = { isOwnedProcess };
