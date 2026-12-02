'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// The packaged Python supplies mkfifo on every supported Unix host. Calling an
// external host coreutils binary under private library paths is not portable.
// Paths are arguments, never interpolated into this fixed program or a shell.
const PROGRAM = `import os, stat, sys
created = []
opened = []
os.umask(0o077)
try:
    for value in sys.argv[1:]:
        parent, leaf = os.path.split(value)
        fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        opened.append(fd)
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError()
        os.mkfifo(leaf, 0o600, dir_fd=fd)
        info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
        created.append((fd, leaf, info.st_ino))
        if not stat.S_ISFIFO(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
            raise ValueError()
except Exception:
    for fd, leaf, inode in reversed(created):
        try:
            current = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
            if current.st_ino == inode and stat.S_ISFIFO(current.st_mode):
                os.unlink(leaf, dir_fd=fd)
        except OSError:
            pass
    sys.exit(1)
finally:
    for fd in opened:
        os.close(fd)
`;
function fail(code = 'FIFO_CREATE_FAILED') {
  throw Object.assign(new Error('Private FIFO creation failed.'), { code });
}
function createPrivateFifos(files, { run = spawnSync } = {}) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 8 || new Set(files).size !== files.length) fail('FIFO_PATH_INVALID');
  for (const file of files) {
    if (typeof file !== 'string' || Buffer.byteLength(file) > 4096 || file.includes('\0') || !path.isAbsolute(file) || path.resolve(file) !== file || ['.', '..', '/'].includes(path.basename(file))) fail('FIFO_PATH_INVALID');
    let parent;
    try { parent = fs.lstatSync(path.dirname(file)); } catch { fail('FIFO_PARENT_UNSAFE'); }
    if (!parent.isDirectory() || parent.isSymbolicLink() || process.getuid && parent.uid !== process.getuid() || (parent.mode & 0o7777) !== 0o700) fail('FIFO_PARENT_UNSAFE');
    try { fs.lstatSync(file); fail('FIFO_TARGET_EXISTS'); }
    catch (error) { if (error.code !== 'ENOENT') { if (error.code === 'FIFO_TARGET_EXISTS') throw error; fail(); } }
  }
  let result;
  try { result = run('python3', ['-I', '-c', PROGRAM, ...files], { encoding: 'utf8', timeout: 5000, maxBuffer: 4096, windowsHide: true, shell: false }); }
  catch { fail(); }
  if (!result || result.error || result.signal || result.status !== 0) fail();
  try {
    for (const file of files) {
      const stat = fs.lstatSync(file);
      if (!stat.isFIFO() || stat.isSymbolicLink() || process.getuid && stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o600) fail();
    }
  } catch { fail(); }
  return files.length;
}
module.exports = { createPrivateFifos };
