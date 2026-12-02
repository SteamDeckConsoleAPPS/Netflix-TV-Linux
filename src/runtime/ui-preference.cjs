'use strict';
const { createHash } = require('node:crypto');

const BUILD = '20261016_37301';
const BOOTSTRAP_SHA256 = '7bfe608e823380061e4f0dcc99e4cb35169e9f68b676d17dec4f3b90afdf604e';
const PROFILE_ANCHOR = 'return(0,(o||(o=n("L4Wk"))).setAppConfigReference)(t),(0,(o||(o=n("L4Wk"))).getAppConfigReference)()';
const GETTER_ANCHOR = 'return e?t[e]:t}t.default=function(){return l()}';
const COMMIT_ANCHOR = 'var v=(0,l.default)({},e,(0,(i||(i=n("jQZR"))).getCacheConfiguredFeatures)(),globalThis.__featForce),m=(0,l.default)({},(o||(o=n("ajtB"))).features.untrackedValues,v)';
const NEW_BUILD = '20261127_54832';
const NEW_BOOTSTRAP_SHA256 = '1dc2eec1a85846bb4462f39dc486dae258126144ebea3a80ad116da4533ca1d1';
const NEW_PROFILE_ANCHOR = 'return(0,(i||(i=n(217057))).setAppConfigReference)(t),(0,(i||(i=n(217057))).getAppConfigReference)()';
const NEW_GETTER_ANCHOR = 'return e?t[e]:t}t.getFeatures=function(){return l()}';
const NEW_COMMIT_ANCHOR = 'y=(0,l.default)({},(i||(i=n(70084))).features.untrackedValues,h)';
const ELIGIBILITY_FLAGS = ['eclipseUi', 'isR100', 'deviceSupportsEclipse', 'deviceSupportsEclipseProductization', 'deviceSupportsEclipseLiteProductization', 'supportsEclipseLiteProductization', 'eclipseOnDeppKids', 'supportsEclipseRtl', 'eclipseOnM3DeppGpsCell'];

function rendererInterfaces(gibbon) {
  try {
    const prototype = gibbon?.Widget?.prototype;
    const functions = names => !!prototype && names.every(name => typeof prototype[name] === 'function');
    return {
      widgetTree: functions(['appendChild', 'removeChild', 'addEventListener', 'removeEventListener']),
      geometry: !!prototype && ['x', 'y', 'width', 'height', 'opacity', 'scale', 'cornerRadius', 'clip'].every(name => {
        const property = Object.getOwnPropertyDescriptor(prototype, name);
        return typeof property?.get === 'function' && typeof property?.set === 'function';
      }),
      text: typeof gibbon?.Text === 'function' && typeof gibbon?.measureText === 'function' && typeof gibbon?.fonts?.addFont === 'function',
      images: typeof gibbon?.Image === 'function' && Array.isArray(gibbon?.imageFormats) && gibbon.imageFormats.includes('png'),
      scene: typeof gibbon?.scene?.update === 'function' && gibbon.scene.width > 0 && gibbon.scene.height > 0,
      input: typeof gibbon?.addEventListener === 'function' && typeof gibbon?.removeEventListener === 'function',
      animation: functions(['startAnimation', 'stopAnimation'])
    };
  } catch { return { inspectable: false }; }
}

function decidePreference(mode, features, profile, rendererReady = false) {
  if (mode !== 'modern') return 'service';
  if (!features || typeof features !== 'object') return 'waiting-for-features';
  if (features.eclipseUi === true) return 'service-enabled';
  if (!profile) return 'waiting-for-profile';
  if (!rendererReady) return 'renderer-interfaces-not-supported';
  if (profile.isKids && features.eclipseOnDeppKids !== true) return 'kids-profile-not-supported';
  if (profile.isRtl && features.supportsEclipseRtl !== true) return 'rtl-profile-not-supported';
  if (features.eclipseOnM3DeppGpsCell === true) return 'service-eclipse-data-disabled';
  return 'modern-preferred';
}

function createUiPreference(mode, onStatus = () => {}) {
  if (!['service', 'modern'].includes(mode)) throw new TypeError('Invalid UI mode.');
  let profile, lastReason, lastStatus, profileCaptured = false, featuresObserved = false;
  let eligibility = {}, renderer = {};
  const rendererCache = new WeakMap();
  let copies = new WeakMap();
  const report = reason => {
    const status = {
      requested: mode, reason,
      modernRequested: reason === 'modern-preferred' || reason === 'service-enabled', modernRenderingObserved: false,
      profileCaptured, isKidsType: typeof profile?.isKids, isRtlType: typeof profile?.isRtl,
      ...(typeof profile?.isKids === 'boolean' ? { isKids: profile.isKids } : {}),
      ...(typeof profile?.isRtl === 'boolean' ? { isRtl: profile.isRtl } : {}),
      featuresObserved, eligibleFeatures: eligibility, rendererInterfaces: renderer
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
    apply(features, gibbon) {
      featuresObserved = true;
      eligibility = Object.fromEntries(ELIGIBILITY_FLAGS.map(key => [key, typeof features?.[key] === 'boolean' ? features[key] : null]));
      if (mode === 'modern') {
        if (gibbon && (typeof gibbon === 'object' || typeof gibbon === 'function')) {
          if (!rendererCache.has(gibbon)) rendererCache.set(gibbon, rendererInterfaces(gibbon));
          renderer = rendererCache.get(gibbon);
        } else renderer = rendererInterfaces();
      }
      const reason = decidePreference(mode, features, profile, Object.values(renderer).length > 0 && Object.values(renderer).every(value => value === true));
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
  const expectedHash = build === BUILD ? BOOTSTRAP_SHA256 : build === NEW_BUILD ? NEW_BOOTSTRAP_SHA256 : null;
  if (!expectedHash || createHash('sha256').update(source).digest('hex') !== expectedHash) {
    preference.report('unsupported-ui-build');
    return { preference, patch: code => code };
  }
  return {
    preference,
    patch(code) {
      const replacements = build === NEW_BUILD ? [
        [NEW_PROFILE_ANCHOR, 'return globalThis.__captureUiProfile(t),(0,(i||(i=n(217057))).setAppConfigReference)(t),(0,(i||(i=n(217057))).getAppConfigReference)()'],
        [NEW_GETTER_ANCHOR, 't=globalThis.__applyUiPreference(t,nrdp.gibbon);' + NEW_GETTER_ANCHOR],
        [NEW_COMMIT_ANCHOR, 'y=globalThis.__applyUiPreference((0,l.default)({},(i||(i=n(70084))).features.untrackedValues,h),nrdp.gibbon)']
      ] : [
        [PROFILE_ANCHOR, 'return globalThis.__captureUiProfile(t),(0,(o||(o=n("L4Wk"))).setAppConfigReference)(t),(0,(o||(o=n("L4Wk"))).getAppConfigReference)()'],
        [GETTER_ANCHOR, 't=globalThis.__applyUiPreference(t,nrdp.gibbon);' + GETTER_ANCHOR],
        [COMMIT_ANCHOR, 'var v=(0,l.default)({},e,(0,(i||(i=n("jQZR"))).getCacheConfiguredFeatures)(),globalThis.__featForce),m=globalThis.__applyUiPreference((0,l.default)({},(o||(o=n("ajtB"))).features.untrackedValues,v),nrdp.gibbon)']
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

module.exports = { decidePreference, createUiPreference, prepareUiPreference, rendererInterfaces };
