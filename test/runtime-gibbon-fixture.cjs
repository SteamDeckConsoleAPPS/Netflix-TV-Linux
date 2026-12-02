'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createRuntimeGibbon() {
  const source = fs.readFileSync(path.join(__dirname, '../src/runtime/host.cjs'), 'utf8');
  const start = source.indexOf('function makeGibbon(){');
  const end = source.indexOf("const WCRY = require('./webcrypto.cjs');", start);
  if (start < 0 || end <= start) throw Error('Gibbon factory boundary changed.');
  const make = vm.runInNewContext(`(${source.slice(start, end).trim()})`, {
    process: { env: {} }, FONT_ATTRS: {}, CDN: 'https://assets.nflxext.com/fixture'
  });
  return make();
}

module.exports = { createRuntimeGibbon };
