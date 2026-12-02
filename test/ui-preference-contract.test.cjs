'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { prepareUiPreference } = require('../src/runtime/ui-preference.cjs');
const { createRuntimeGibbon } = require('./runtime-gibbon-fixture.cjs');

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
  const gibbon = createRuntimeGibbon();
  assert.equal(plan.preference.apply(features, gibbon), features);

  const normalized = setConfig.default({ isKids: false });
  assert.equal(normalized.isRtl, false);
  assert.equal(normalized, configStore.getAppConfigReference());
  assert.equal(plan.preference.apply(features, gibbon).eclipseUi, true);
  assert.equal(features.eclipseUi, false);

  setConfig.default({ isKids: true });
  assert.equal(plan.preference.apply(features, gibbon), features);
  assert.equal(statuses.at(-1).reason, 'kids-profile-not-supported');
  setConfig.default({ isKids: false, isRtl: true });
  assert.equal(plan.preference.apply(features, gibbon), features);
  assert.equal(statuses.at(-1).reason, 'rtl-profile-not-supported');
});

const latestBootstrap = process.env.NETFLIX_TV_LATEST_CONTRACT_BOOTSTRAP;
test('audited latest factories retain the original registry and feature update invariant', { skip: !latestBootstrap }, () => {
  const source = fs.readFileSync(latestBootstrap, 'utf8');
  const statuses = [];
  const plan = prepareUiPreference(source, '20261127_54832', 'modern', status => statuses.push(status));
  const transformed = plan.patch(source);
  assert.notEqual(transformed, source);
  assert.equal((transformed.match(/globalThis\.__captureUiProfile\(/g) || []).length, 1);
  assert.equal((transformed.match(/globalThis\.__applyUiPreference\(/g) || []).length, 2);
  new vm.Script(transformed);

  class DetailedError extends Error {
    constructor(detail) { super(detail.type); }
    logAsHandledException() { return this; }
  }
  const registry = { features: { untrackedValues: {} }, handleFeaturesHaveBeenResolved() {} };
  const modules = new Map([
    [772307, { default: value => value?.__esModule ? value : { default: value } }],
    [181009, value => Array.from(value)],
    [918754, { UiFlavors: { Eclipse: 'eclipse' } }],
    [285674, Object.assign],
    [411450, () => { throw new Error('Async entry is outside the bounded factory probe.'); }],
    [357833, { h: (value, prefix) => value.startsWith(prefix) }],
    [584478, () => { throw new Error('Feature-name enumeration is outside this probe.'); }],
    [676652, DetailedError],
    [128776, { assign: Object.assign }],
    [5322, { difference: (left, right) => new Set([...left].filter(item => !right.has(item))) }],
    [655720, { deepEquals: (left, right) => JSON.stringify(left) === JSON.stringify(right) }],
    [589242, { getCacheConfiguredFeatures: () => ({}), setExpectedFeatures() {} }],
    [70084, registry]
  ]);
  const context = vm.createContext({
    __captureUiProfile: plan.preference.captureProfile,
    __applyUiPreference: plan.preference.apply,
    nrdp: { gibbon: createRuntimeGibbon() }
  });
  function originalFactory(id, followingId) {
    const marker = `${id}:function(`;
    const start = transformed.indexOf(marker) + String(id).length + 1;
    const end = transformed.indexOf(`},${followingId}:function(`, start) + 1;
    assert.ok(start > String(id).length && end > start, `Original ${id} factory found`);
    const exports = {};
    const factory = vm.runInContext(`(${transformed.slice(start, end)})`, context);
    factory({}, exports, key => {
      assert.ok(modules.has(key), `Bounded dependency ${key}`);
      return modules.get(key);
    });
    modules.set(id, exports);
    return exports;
  }
  const configStore = originalFactory(217057, 589242);
  const setConfig = originalFactory(24978, 988228);
  originalFactory(532155, 928336);
  const getter = originalFactory(557768, 107599);
  const setter = originalFactory(988228, 714371);
  const features = { eclipseUi: false, deviceSupportsEclipse: false, isR100: true, eclipseOnDeppKids: false, supportsEclipseRtl: false };

  const normalized = setConfig.setAppConfig({ isKids: false });
  assert.equal(normalized, configStore.getAppConfigReference());
  assert.equal(normalized.isRtl, false);
  setter.setFeatures(features);
  assert.equal(getter.getFeature('eclipseUi'), true);
  assert.equal(getter.getFeatures().deviceSupportsEclipse, false);
  assert.equal(registry.features.eclipseUi, false);
  assert.equal(features.eclipseUi, false);
  assert.doesNotThrow(() => setter.setFeatures(features));

  setConfig.setAppConfig({ isKids: true });
  assert.equal(getter.getFeature('eclipseUi'), false);
  assert.equal(statuses.at(-1).reason, 'kids-profile-not-supported');
  assert.doesNotThrow(() => setter.setFeatures(features));
  assert.equal(registry.features.eclipseUi, false);

  setConfig.setAppConfig({ isKids: false, isRtl: true });
  assert.equal(getter.getFeature('eclipseUi'), false);
  assert.equal(statuses.at(-1).reason, 'rtl-profile-not-supported');
  assert.doesNotThrow(() => setter.setFeatures(features));
  assert.equal(prepareUiPreference(source, '20261127_54832', 'service').patch(source), source);
  assert.equal(prepareUiPreference(source + '\n', '20261127_54832', 'modern').patch(source), source);
});
