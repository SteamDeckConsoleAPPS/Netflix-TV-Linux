'use strict';
const { createHash } = require('node:crypto');

const BUILD = '20261016_37301';
const BOOTSTRAP_SHA256 = '7bfe608e823380061e4f0dcc99e4cb35169e9f68b676d17dec4f3b90afdf604e';
const PROFILE_ANCHOR = 'return(0,(o||(o=n("L4Wk"))).setAppConfigReference)(t),(0,(o||(o=n("L4Wk"))).getAppConfigReference)()';
const GETTER_ANCHOR = 'return e?t[e]:t}t.default=function(){return l()}';
const COMMIT_ANCHOR = 'var v=(0,l.default)({},e,(0,(i||(i=n("jQZR"))).getCacheConfiguredFeatures)(),globalThis.__featForce),m=(0,l.default)({},(o||(o=n("ajtB"))).features.untrackedValues,v)';
const ELIGIBILITY_FLAGS = ['eclipseUi', 'isR100', 'deviceSupportsEclipse', 'deviceSupportsEclipseProductization', 'deviceSupportsEclipseLiteProductization', 'supportsEclipseLiteProductization', 'eclipseOnDeppKids', 'supportsEclipseRtl', 'eclipseOnM3DeppGpsCell'];

function decidePreference(mode, features, profile) {
  if (mode !== 'modern') return 'service';
  if (!features || typeof features !== 'object') return 'waiting-for-features';
  if (features.eclipseUi === true) return 'service-enabled';
  if (!profile || typeof profile.isKids !== 'boolean' || typeof profile.isRtl !== 'boolean') return 'waiting-for-profile';
  if (features.isR100 !== true) return 'device-generation-not-supported';
  const standard = features.deviceSupportsEclipse === true || features.deviceSupportsEclipseProductization === true;
  const lite = features.deviceSupportsEclipseLiteProductization === true;
  if (!standard && !lite) return 'device-ui-not-supported';
  if (!standard && features.supportsEclipseLiteProductization !== true) return 'lite-ui-selection-not-supported';
  if (profile.isKids && features.eclipseOnDeppKids !== true) return 'kids-profile-not-supported';
  if (profile.isRtl && features.supportsEclipseRtl !== true) return 'rtl-profile-not-supported';
  if (features.eclipseOnM3DeppGpsCell === true) return 'service-eclipse-data-disabled';
  return 'modern-preferred';
}

function createUiPreference(mode, onStatus = () => {}) {
  if (!['service', 'modern'].includes(mode)) throw new TypeError('Invalid UI mode.');
  let profile, lastReason, lastStatus, profileCaptured = false, featuresObserved = false;
  let eligibility = {};
  let copies = new WeakMap();
  const report = reason => {
    const status = {
      requested: mode, reason,
      modernRequested: reason === 'modern-preferred' || reason === 'service-enabled', modernRenderingObserved: false,
      profileCaptured, isKidsType: typeof profile?.isKids, isRtlType: typeof profile?.isRtl,
      ...(typeof profile?.isKids === 'boolean' ? { isKids: profile.isKids } : {}),
      ...(typeof profile?.isRtl === 'boolean' ? { isRtl: profile.isRtl } : {}),
      featuresObserved, eligibleFeatures: eligibility
    };
    const signature = JSON.stringify(status);
    if (signature !== lastStatus) {
      lastReason = reason;
      lastStatus = signature;
      onStatus(status);
    }
  };
  report(mode === 'service' ? 'service' : 'waiting-for-profile');
  return {
    captureProfile(appConfig) {
      profileCaptured = true;
      profile = { isKids: appConfig?.isKids, isRtl: appConfig?.isRtl };
      copies = new WeakMap();
      report(lastReason);
      return appConfig;
    },
    apply(features) {
      featuresObserved = true;
      eligibility = Object.fromEntries(ELIGIBILITY_FLAGS.map(key => [key, typeof features?.[key] === 'boolean' ? features[key] : null]));
      const reason = decidePreference(mode, features, profile);
      report(reason);
      if (reason !== 'modern-preferred') return features;
      if (!copies.has(features)) copies.set(features, { ...features, eclipseUi: true });
      return copies.get(features);
    },
    report
  };
}

function prepareUiPreference(source, build, mode, onStatus) {
  const preference = createUiPreference(mode, onStatus);
  if (mode === 'service') return { preference, patch: code => code };
  if (build !== BUILD || createHash('sha256').update(source).digest('hex') !== BOOTSTRAP_SHA256) {
    preference.report('unsupported-ui-build');
    return { preference, patch: code => code };
  }
  return {
    preference,
    patch(code) {
      const replacements = [
        [PROFILE_ANCHOR, 'return globalThis.__captureUiProfile(t),(0,(o||(o=n("L4Wk"))).setAppConfigReference)(t),(0,(o||(o=n("L4Wk"))).getAppConfigReference)()'],
        [GETTER_ANCHOR, 't=globalThis.__applyUiPreference(t);' + GETTER_ANCHOR],
        [COMMIT_ANCHOR, 'var v=(0,l.default)({},e,(0,(i||(i=n("jQZR"))).getCacheConfiguredFeatures)(),globalThis.__featForce),m=globalThis.__applyUiPreference((0,l.default)({},(o||(o=n("ajtB"))).features.untrackedValues,v))']
      ];
      if (replacements.some(([anchor]) => code.split(anchor).length !== 2)) {
        preference.report('ui-hook-mismatch');
        return code;
      }
      for (const [anchor, replacement] of replacements) code = code.replace(anchor, replacement);
      return code;
    }
  };
}

module.exports = { decidePreference, createUiPreference, prepareUiPreference };
