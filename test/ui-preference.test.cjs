'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decidePreference, createUiPreference, prepareUiPreference } = require('../src/runtime/ui-preference.cjs');
const { parseArgs } = require('../src/app/main.cjs');
const { createRuntimeGibbon } = require('./runtime-gibbon-fixture.cjs');

const adultLtr = { isKids: false, isRtl: false };
const supported = { eclipseUi: false, isR100: true, deviceSupportsEclipse: true };

test('modern UI is an explicit validated preference and service remains the default', () => {
  assert.equal(parseArgs([]).uiMode, 'service');
  assert.equal(parseArgs(['--ui-mode', 'modern']).uiMode, 'modern');
  assert.throws(() => parseArgs(['--ui-mode', 'other']), { code: 'INVALID_CONFIG' });
});

test('modern preference requires resolved profile and actual renderer interfaces, not cosmetic rollout flags', () => {
  assert.equal(decidePreference('modern', supported), 'waiting-for-profile');
  assert.equal(decidePreference('modern', supported, adultLtr), 'renderer-interfaces-not-supported');
  assert.equal(decidePreference('modern', { eclipseUi: false }, adultLtr, true), 'modern-preferred');
  assert.equal(decidePreference('modern', { ...supported, eclipseOnM3DeppGpsCell: true }, adultLtr, true), 'service-eclipse-data-disabled');
});

test('kids and RTL support must come from the original resolved features', () => {
  assert.equal(decidePreference('modern', supported, { isKids: true, isRtl: false }, true), 'kids-profile-not-supported');
  assert.equal(decidePreference('modern', supported, { isKids: false, isRtl: true }, true), 'rtl-profile-not-supported');
  assert.equal(decidePreference('modern', supported, { isKids: undefined, isRtl: false }, true), 'modern-preferred');
  assert.equal(decidePreference('modern', { ...supported, eclipseOnDeppKids: true, supportsEclipseRtl: true }, { isKids: true, isRtl: true }, true), 'modern-preferred');
});

test('preference changes only the UI selector, keeps original registry and resets on profile change', () => {
  const statuses = [], preference = createUiPreference('modern', status => statuses.push(status));
  const gibbon = createRuntimeGibbon();
  const features = { ...supported, canWatchNow: false, account: 'unchanged' };
  assert.equal(preference.apply(features, gibbon), features);
  const appConfig = { isKids: false, isRtl: false };
  assert.equal(preference.captureProfile(appConfig), appConfig);
  const selected = preference.apply(features, gibbon);
  assert.deepEqual(selected, { ...features, eclipseUi: true });
  assert.equal(features.eclipseUi, false);
  assert.equal(selected.canWatchNow, false);
  assert.equal(preference.apply(features, gibbon), selected);
  assert.equal(statuses.at(-1).reason, 'modern-preferred');
  assert.equal(statuses.at(-1).modernRequested, true);
  assert.equal(statuses.at(-1).modernRenderingObserved, false);
  assert.equal(statuses.at(-1).profileCaptured, true);
  assert.equal(statuses.at(-1).isKids, false);
  assert.equal(statuses.at(-1).isRtl, false);
  preference.captureProfile({ isKids: true, isRtl: false });
  assert.equal(preference.apply(features, gibbon), features);
  assert.equal(statuses.at(-1).reason, 'kids-profile-not-supported');
});

test('safe diagnostics distinguish missing hooks from incomplete contracts without exposing payloads', () => {
  const statuses = [], preference = createUiPreference('modern', status => statuses.push(status));
  const gibbon = createRuntimeGibbon();
  assert.equal(statuses.at(-1).profileCaptured, false);
  assert.equal(statuses.at(-1).featuresObserved, false);
  preference.captureProfile({ isKids: 'not-a-boolean-private-value', isRtl: false, token: 'private-token', profileName: 'private-profile' });
  let status = statuses.at(-1);
  assert.equal(status.profileCaptured, true);
  assert.equal(status.isKidsType, 'string');
  assert.equal(status.isRtlType, 'boolean');
  assert.equal('isKids' in status, false);
  assert.equal(status.isRtl, false);
  preference.apply({ ...supported, deviceSupportsEclipseProductization: 'private-feature-value', session: 'private-session' }, gibbon);
  status = statuses.at(-1);
  assert.equal(status.featuresObserved, true);
  assert.equal(status.eligibleFeatures.deviceSupportsEclipse, true);
  assert.equal(status.eligibleFeatures.deviceSupportsEclipseProductization, null);
  assert.equal(status.reason, 'kids-profile-not-supported');
  assert.doesNotMatch(JSON.stringify(statuses), /private|profileName|token|session/);
});

test('current runtime factory exposes required primitives and removing one prevents preference', () => {
  const statuses = [], preference = createUiPreference('modern', status => statuses.push(status));
  preference.captureProfile({ isKids: undefined, isRtl: false });
  const gibbon = createRuntimeGibbon();
  const features = { eclipseUi: false, deviceSupportsEclipse: false, deviceSupportsEclipseProductization: false, deviceSupportsEclipseLiteProductization: false };
  assert.equal(preference.apply(features, gibbon).eclipseUi, true);
  assert.ok(Object.values(statuses.at(-1).rendererInterfaces).every(Boolean));
  const incomplete = createRuntimeGibbon();
  delete incomplete.measureText;
  assert.equal(preference.apply(features, incomplete), features);
  assert.equal(statuses.at(-1).reason, 'renderer-interfaces-not-supported');
  assert.equal(statuses.at(-1).rendererInterfaces.text, false);
});

test('service mode preserves every original decision and unknown bundles are never rewritten', () => {
  const service = createUiPreference('service');
  service.captureProfile({ isKids: false, isRtl: false });
  assert.equal(service.apply(supported), supported);
  const statuses = [];
  const plan = prepareUiPreference('original-script', '20261016_37301', 'modern', status => statuses.push(status));
  assert.equal(plan.patch('original-script'), 'original-script');
  assert.equal(statuses.at(-1).reason, 'unsupported-ui-build');
});
