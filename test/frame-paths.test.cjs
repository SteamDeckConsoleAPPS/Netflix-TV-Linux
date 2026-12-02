'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFrameDirectory, requireFrameDirectory } = require('../src/core/paths.cjs');
test('concurrent players use different private frame directories', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-frames-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = createFrameDirectory(root, root), b = createFrameDirectory(root, root);
  assert.notEqual(a, b);
  for (const dir of [a, b]) {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(requireFrameDirectory({ NETFLIX_TV_FRAME_DIR: dir }), dir);
  }
  fs.chmodSync(a, 0o755);
  assert.throws(() => requireFrameDirectory({ NETFLIX_TV_FRAME_DIR: a }), { code: 'UNSAFE_DIRECTORY' });
  const link = path.join(root, 'link'); fs.symlinkSync(b, link);
  assert.throws(() => requireFrameDirectory({ NETFLIX_TV_FRAME_DIR: link }), { code: 'UNSAFE_DIRECTORY' });
});
