'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decidePreference, createUiPreference, prepareUiPreference } = require('../src/runtime/ui-preference.cjs');
const { parseArgs } = require('../src/app/main.cjs');

const adultLtr = { isKids: false, isRtl: false };
const supported = { eclipseUi: false, isR100: true, deviceSupportsEclipse: true };

test('modern UI is an explicit validated preference and service remains the default', () => {
  assert.equal(parseArgs([]).uiMode, 'service');
  assert.equal(parseArgs(['--ui-mode', 'modern']).uiMode, 'modern');
  assert.throws(() => parseArgs(['--ui-mode', 'other']), { code: 'INVALID_CONFIG' });
});

test('modern preference fails closed until original device and profile inputs are known', () => {
  assert.equal(decidePreference('modern', supported), 'waiting-for-profile');
  assert.equal(decidePreference('modern', supported, { isRtl: false }), 'waiting-for-profile');
  assert.equal(decidePreference('modern', { ...supported, isR100: false }, adultLtr), 'device-generation-not-supported');
  assert.equal(decidePreference('modern', { eclipseUi: false, isR100: true }, adultLtr), 'device-ui-not-supported');
  assert.equal(decidePreference('modern', { eclipseUi: false, isR100: true, deviceSupportsEclipseLiteProductization: true }, adultLtr), 'lite-ui-selection-not-supported');
  assert.equal(decidePreference('modern', { ...supported, eclipseOnM3DeppGpsCell: true }, adultLtr), 'service-eclipse-data-disabled');
});

test('kids and RTL support must come from the original resolved features', () => {
  assert.equal(decidePreference('modern', supported, { isKids: true, isRtl: false }), 'kids-profile-not-supported');
  assert.equal(decidePreference('modern', supported, { isKids: false, isRtl: true }), 'rtl-profile-not-supported');
  assert.equal(decidePreference('modern', { ...supported, eclipseOnDeppKids: true, supportsEclipseRtl: true }, { isKids: true, isRtl: true }), 'modern-preferred');
});

test('preference changes only the UI selector, keeps original registry and resets on profile change', () => {
  const statuses = [], preference = createUiPreference('modern', status => statuses.push(status));
  const features = { ...supported, canWatchNow: false, account: 'unchanged' };
  assert.equal(preference.apply(features), features);
  const appConfig = { isKids: false, isRtl: false };
  assert.equal(preference.captureProfile(appConfig), appConfig);
  const selected = preference.apply(features);
  assert.deepEqual(selected, { ...features, eclipseUi: true });
  assert.equal(features.eclipseUi, false);
  assert.equal(selected.canWatchNow, false);
  assert.equal(preference.apply(features), selected);
  assert.equal(statuses.at(-1).reason, 'modern-preferred');
  assert.equal(statuses.at(-1).modernRequested, true);
  assert.equal(statuses.at(-1).modernRenderingObserved, false);
  assert.equal(statuses.at(-1).profileCaptured, true);
  assert.equal(statuses.at(-1).isKids, false);
  assert.equal(statuses.at(-1).isRtl, false);
  preference.captureProfile({ isKids: true, isRtl: false });
  assert.equal(preference.apply(features), features);
  assert.equal(statuses.at(-1).reason, 'kids-profile-not-supported');
});

test('safe diagnostics distinguish missing hooks from incomplete contracts without exposing payloads', () => {
  const statuses = [], preference = createUiPreference('modern', status => statuses.push(status));
  assert.equal(statuses.at(-1).profileCaptured, false);
  assert.equal(statuses.at(-1).featuresObserved, false);
  preference.captureProfile({ isKids: 'not-a-boolean-private-value', isRtl: false, token: 'private-token', profileName: 'private-profile' });
  let status = statuses.at(-1);
  assert.equal(status.profileCaptured, true);
  assert.equal(status.isKidsType, 'string');
  assert.equal(status.isRtlType, 'boolean');
  assert.equal('isKids' in status, false);
  assert.equal(status.isRtl, false);
  preference.apply({ ...supported, deviceSupportsEclipseProductization: 'private-feature-value', session: 'private-session' });
  status = statuses.at(-1);
  assert.equal(status.featuresObserved, true);
  assert.equal(status.eligibleFeatures.deviceSupportsEclipse, true);
  assert.equal(status.eligibleFeatures.deviceSupportsEclipseProductization, null);
  assert.equal(status.reason, 'waiting-for-profile');
  assert.doesNotMatch(JSON.stringify(statuses), /private|profileName|token|session/);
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
