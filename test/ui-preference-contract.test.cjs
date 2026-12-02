'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { prepareUiPreference } = require('../src/runtime/ui-preference.cjs');

const bootstrap = process.env.NETFLIX_TV_CONTRACT_BOOTSTRAP;
test('audited original app-config normalization drives the UI profile guard', { skip: !bootstrap }, () => {
  const source = fs.readFileSync(bootstrap, 'utf8');
  const statuses = [];
  const plan = prepareUiPreference(source, '20261016_37301', 'modern', status => statuses.push(status));
  let transformed = source.replace('return e?t[e]:t}t.default=function(){return l()}', 'if(t&&globalThis.__featForce)for(var __k in globalThis.__featForce)t[__k]=globalThis.__featForce[__k];return e?t[e]:t}t.default=function(){return l()}');
  transformed = transformed.replace('var v=(0,l.default)({},e,(0,(i||(i=n("jQZR"))).getCacheConfiguredFeatures)()),m=', 'var v=(0,l.default)({},e,(0,(i||(i=n("jQZR"))).getCacheConfiguredFeatures)(),globalThis.__featForce),m=');
  transformed = plan.patch(transformed);
  assert.notEqual(statuses.at(-1).reason, 'unsupported-ui-build');
  assert.notEqual(statuses.at(-1).reason, 'ui-hook-mismatch');
  new vm.Script(transformed);

  const context = vm.createContext({ __captureUiProfile: plan.preference.captureProfile });
  const modules = new Map([
    ['TqRt', { default: value => value?.__esModule ? value : { default: value } }],
    ['siCl', Object.assign]
  ]);
  function originalFactory(id, followingId) {
    const marker = `${id}:function(`;
    const quotedMarker = `"${id}":function(`;
    const start = transformed.indexOf(marker) >= 0 ? transformed.indexOf(marker) + id.length + 1 : transformed.indexOf(quotedMarker) + id.length + 3;
    const endMarker = `},${followingId}:function(`;
    const quotedEnd = `},"${followingId}":function(`;
    const end = transformed.indexOf(endMarker, start) >= 0 ? transformed.indexOf(endMarker, start) + 1 : transformed.indexOf(quotedEnd, start) + 1;
    assert.ok(start > 0 && end > start, `Original ${id} factory found`);
    const exports = {};
    const factory = vm.runInContext(`(${transformed.slice(start, end)})`, context);
    factory({}, exports, key => { assert.ok(modules.has(key), `Bounded dependency ${key}`); return modules.get(key); });
    modules.set(id, exports);
    return exports;
  }
  const configStore = originalFactory('L4Wk', 'L58g');
  const setConfig = originalFactory('3PV4', '3Sk7');
  const features = { isR100: true, deviceSupportsEclipse: true, eclipseUi: false };
  assert.equal(plan.preference.apply(features), features);

  const normalized = setConfig.default({ isKids: false });
  assert.equal(normalized.isRtl, false);
  assert.equal(normalized, configStore.getAppConfigReference());
  assert.equal(plan.preference.apply(features).eclipseUi, true);
  assert.equal(features.eclipseUi, false);

  setConfig.default({ isKids: true });
  assert.equal(plan.preference.apply(features), features);
  assert.equal(statuses.at(-1).reason, 'kids-profile-not-supported');
  setConfig.default({ isKids: false, isRtl: true });
  assert.equal(plan.preference.apply(features), features);
  assert.equal(statuses.at(-1).reason, 'rtl-profile-not-supported');
});
