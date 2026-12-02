'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProfileSettingsStore, cookieScopeHash, SCHEMA } = require('../src/core/profile-settings.cjs');

const scope = { NetflixId: 'private-auth-fixture', SecureNetflixId: 'private-secure-fixture' };
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-profile-settings-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return new ProfileSettingsStore(directory);
}
function proof(guid = 'private-profile-a', isKidsProfile = false, overrides = {}) {
  return {
    scope, currentProfile: { guid }, userAccount: { guid },
    profilesSummaryRequest: { summary: { items: [{ guid, isCurrent: true, isKidsProfile }, { guid: 'ProfileAddHint' }] } },
    pendingStatus: { inSync: true }, userSettings: {}, ...overrides
  };
}

test('only genuine matching active profile data stages the missing setting privately', t => {
  const store = fixture(t), input = proof(), before = JSON.stringify(input);
  assert.deepEqual(store.stage(input), { reason: 'restart-required', verified: false, restartRequired: true, staged: true });
  assert.equal(JSON.stringify(input), before);
  const record = store.readForScope(scope);
  assert.equal(record.schema, SCHEMA);
  assert.equal(record.isKids, false);
  assert.match(record.profileHash, /^[a-f0-9]{64}$/);
  assert.equal(record.cookieScopeHash, cookieScopeHash(scope));
  assert.equal(Object.isFrozen(record), true);
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(store.directory).mode & 0o777, 0o700);
  assert.doesNotMatch(fs.readFileSync(store.file, 'utf8'), /private-|NetflixId|SecureNetflixId|guid/);
  assert.equal(store.readForScope({ NetflixId: 'different-auth' }), null);
});

test('a same cached setting is not repeatedly staged when boot injection failed', t => {
  const store = fixture(t);
  store.stage(proof());
  const before = fs.readFileSync(store.file, 'utf8');
  assert.deepEqual(store.stage(proof()), { reason: 'cached-setting-not-applied', verified: false, restartRequired: false, staged: false });
  assert.equal(fs.readFileSync(store.file, 'utf8'), before);
});

test('provisional injection becomes verified only after genuine current-profile proof', t => {
  const store = fixture(t);
  store.stage(proof());
  const injected = store.readForScope(scope);
  assert.deepEqual(store.stage(proof('private-profile-a', false, { userSettings: { isKids: false }, injected })), { reason: 'verified-injected-setting', verified: true, restartRequired: false, staged: false });
  const mismatch = store.stage(proof('private-profile-a', false, { userAccount: { guid: 'private-other-profile' }, userSettings: { isKids: false }, injected }));
  assert.equal(mismatch.verified, false);
  assert.equal(mismatch.reason, 'profile-identity-mismatch');
});

test('a changed profile with unchanged auth cookies stages its actual kids mode for a fresh feature graph', t => {
  const store = fixture(t);
  store.stage(proof());
  const injected = store.readForScope(scope);
  const changed = store.stage(proof('private-profile-b', true, { userSettings: { isKids: false }, injected }));
  assert.equal(changed.restartRequired, true);
  assert.equal(changed.verified, false);
  const next = store.readForScope(scope);
  assert.notEqual(next.profileHash, injected.profileHash);
  assert.equal(next.isKids, true);
  const verified = store.stage(proof('private-profile-b', true, { userSettings: { isKids: true }, injected: next }));
  assert.equal(verified.verified, true);
});

test('profile changes require fresh boot even when both genuine profiles use the same kids mode', t => {
  const store = fixture(t);
  store.stage(proof());
  const injected = store.readForScope(scope);
  assert.equal(store.stage(proof('private-profile-b', false, { userSettings: { isKids: false }, injected })).restartRequired, true);
});

test('service-updated profile modes require a fresh boot for adult/kids transitions', t => {
  for (const [oldMode, nextMode] of [[false, true], [true, false], [false, false]]) {
    const store = fixture(t);
    store.stage(proof('private-profile-before', oldMode));
    const injected = store.readForScope(scope);
    const input = proof('private-profile-after', nextMode, { userSettings: { isKids: nextMode }, injected });
    const before = JSON.stringify(input);
    const result = store.stage(input);
    assert.equal(result.verified, false);
    assert.equal(result.restartRequired, true);
    assert.equal(result.staged, true);
    assert.equal(JSON.stringify(input), before);
    const next = store.readForScope(scope);
    assert.equal(next.isKids, nextMode);
    assert.notEqual(next.profileHash, injected.profileHash);
    // Repeated evaluation before the one supervised restart is still blocked.
    assert.equal(store.stage(input).restartRequired, true);
    assert.equal(store.stage(input).staged, false);
    const booted = proof('private-profile-after', nextMode, { userSettings: { isKids: nextMode }, injected: next });
    assert.equal(store.stage(booted).verified, true);
    assert.equal(store.stage(booted).restartRequired, false);
  }
});

test('a cleared provisional field stages only a proven profile change without restart loops', t => {
  const store = fixture(t);
  store.stage(proof('private-profile-before', false));
  const injected = store.readForScope(scope);
  assert.equal(store.stage(proof('private-profile-before', false, { userSettings: {}, injected })).reason, 'cached-setting-not-applied');
  for (const mode of [true, false]) {
    const changed = proof('private-profile-after', mode, { userSettings: {}, injected });
    assert.equal(store.stage(changed).restartRequired, true);
    const next = store.readForScope(scope);
    assert.equal(next.isKids, mode);
    const booted = proof('private-profile-after', mode, { userSettings: { isKids: mode }, injected: next });
    assert.equal(store.stage(booted).verified, true);
    assert.equal(store.stage(booted).restartRequired, false);
  }
});

test('a service-updated mode for the same real profile still refreshes the feature graph', t => {
  const store = fixture(t);
  store.stage(proof('private-profile-a', false));
  const injected = store.readForScope(scope);
  const changed = proof('private-profile-a', true, { userSettings: { isKids: true }, injected });
  assert.equal(store.stage(changed).restartRequired, true);
  assert.equal(store.stage(proof('private-profile-a', true, { userSettings: { isKids: true }, injected: store.readForScope(scope) })).verified, true);
});

test('foreign defined modes and malformed injection markers remain blocked after real-profile proof', t => {
  const store = fixture(t);
  store.stage(proof('private-profile-a', false));
  const injected = store.readForScope(scope), before = fs.readFileSync(store.file, 'utf8');
  for (const marker of [true, {}, { ...injected, schema: 'invalid' }, { ...injected, extra: true }]) {
    const result = store.stage(proof('private-profile-b', true, { userSettings: { isKids: true }, injected: marker }));
    assert.equal(result.reason, 'injection-provenance-mismatch');
    assert.equal(result.restartRequired, false);
  }
  for (const value of [true, null, 'false', 0]) {
    const result = store.stage(proof('private-profile-b', false, { userSettings: { isKids: value }, injected }));
    assert.equal(result.verified, false);
    assert.equal(result.restartRequired, false);
  }
  assert.equal(fs.readFileSync(store.file, 'utf8'), before);
});

test('service profile transitions cannot stage while actual identity or synchronization is unknown', t => {
  const store = fixture(t);
  store.stage(proof('private-profile-a', false));
  const injected = store.readForScope(scope), before = fs.readFileSync(store.file, 'utf8');
  for (const override of [
    { currentProfile: {} },
    { userAccount: { guid: 'private-profile-a' } },
    { pendingStatus: { inSync: false } },
    { pendingStatus: { inSync: true, pendingProfile: { guid: 'private-profile-a' } } },
    { profilesSummaryRequest: { summary: { items: [{ guid: 'private-profile-b', isCurrent: true }] } } },
  ]) {
    const result = store.stage(proof('private-profile-b', true, { userSettings: { isKids: true }, injected, ...override }));
    assert.equal(result.verified, false);
    assert.equal(result.restartRequired, false);
  }
  assert.equal(fs.readFileSync(store.file, 'utf8'), before);
});

test('a proven profile transition binds rotated cookies only through a fresh boot', t => {
  const store = fixture(t);
  store.stage(proof('private-profile-a', false));
  const injected = store.readForScope(scope);
  const rotated = { NetflixId: 'private-rotated-auth', SecureNetflixId: 'private-rotated-secure' };
  const result = store.stage(proof('private-profile-b', true, { scope: rotated, userSettings: { isKids: true }, injected }));
  assert.equal(result.verified, false);
  assert.equal(result.restartRequired, true);
  assert.equal(store.readForScope(scope), null);
  const next = store.readForScope(rotated);
  assert.equal(store.stage(proof('private-profile-b', true, { scope: rotated, userSettings: { isKids: true }, injected: next })).verified, true);
});

test('service-provided values are never replaced or disguised as injected values', t => {
  const store = fixture(t);
  assert.equal(store.stage(proof('private-profile-a', true, { userSettings: { isKids: true } })).reason, 'verified-service-setting');
  assert.equal(fs.existsSync(store.file), false);
  assert.equal(store.stage(proof('private-profile-a', true, { userSettings: { isKids: false } })).reason, 'service-profile-mode-mismatch');
  assert.equal(store.stage(proof('private-profile-a', false, { userSettings: { isKids: null } })).reason, 'service-setting-mode-unknown');
  assert.equal(store.stage(proof('private-profile-a', false, { userSettings: { isKids: false }, injected: true })).reason, 'injection-provenance-mismatch');
  assert.equal(fs.existsSync(store.file), false);
});

test('missing modes, identities, active-profile proof and pending switches fail closed', t => {
  const store = fixture(t);
  const invalid = [
    proof('private-profile-a', undefined),
    proof('private-profile-a', 0),
    proof('private-profile-a', false, { currentProfile: {} }),
    proof('private-profile-a', false, { userAccount: { guid: 'private-other' } }),
    proof('private-profile-a', false, { pendingStatus: { inSync: false } }),
    proof('private-profile-a', false, { pendingStatus: { inSync: true, pendingProfile: { guid: 'private-other' } } }),
    proof('private-profile-a', false, { userSettings: undefined }),
    proof('private-profile-a', false, { profilesSummaryRequest: { summary: { items: [] } } }),
    proof('private-profile-a', false, { profilesSummaryRequest: { summary: { items: [{ guid: 'private-a', isCurrent: true, isKidsProfile: false }, { guid: 'private-b', isCurrent: true, isKidsProfile: true }] } } }),
    proof('private-profile-a', false, { profilesSummaryRequest: { summary: { items: [{ guid: 'private-profile-a', isCurrent: 'true', isKidsProfile: false }] } } }),
    proof('private-profile-a', false, { profilesSummaryRequest: { summary: { items: [{ guid: 'private-profile-a', isCurrent: true, isKidsProfile: false }, { guid: 'private-unknown-active-state', isKidsProfile: false }] } } })
  ];
  invalid[0].profilesSummaryRequest.summary.items[0].isKidsProfile = undefined;
  for (const input of invalid) {
    const result = store.stage(input);
    assert.equal(result.verified, false);
    assert.equal(result.restartRequired, false);
  }
  assert.equal(fs.existsSync(store.file), false);
  for (const empty of [null, {}, { NetflixId: '' }, { NetflixId: 3 }]) {
    assert.equal(cookieScopeHash(empty), null);
    assert.equal(store.readForScope(empty), null);
    assert.equal(store.stage(proof('private-profile-a', false, { scope: empty })).reason, 'cookie-scope-unavailable');
  }
});

test('cookie rotation can refresh the private binding only after the actual injected profile is verified', t => {
  const store = fixture(t);
  store.stage(proof('private-profile-a', true));
  const injected = store.readForScope(scope);
  const refreshedScope = { NetflixId: 'private-rotated-auth', SecureNetflixId: 'private-rotated-secure' };
  const result = store.stage(proof('private-profile-a', true, { scope: refreshedScope, userSettings: { isKids: true }, injected }));
  assert.equal(result.verified, true);
  assert.equal(result.restartRequired, false);
  assert.equal(store.readForScope(scope), null);
  assert.equal(store.readForScope(refreshedScope).isKids, true);
});

test('unsafe links, broad permissions and invalid cache records are rejected', t => {
  const store = fixture(t);
  const target = path.join(store.directory, 'target');
  fs.writeFileSync(target, 'private-unchanged', { mode: 0o600 });
  fs.symlinkSync(target, store.file);
  assert.throws(() => store.readForScope(scope), { code: 'UNSAFE_PROFILE_SETTINGS' });
  assert.equal(fs.readFileSync(target, 'utf8'), 'private-unchanged');
  fs.unlinkSync(store.file);
  fs.linkSync(target, store.file);
  assert.throws(() => store.readForScope(scope), { code: 'UNSAFE_PROFILE_SETTINGS' });
  fs.unlinkSync(store.file);
  store.stage(proof());
  fs.chmodSync(store.file, 0o644);
  assert.throws(() => store.readForScope(scope), { code: 'UNSAFE_PROFILE_SETTINGS' });
  fs.chmodSync(store.file, 0o600);
  fs.writeFileSync(store.file, JSON.stringify({ ...store.read(), rawCookie: 'private-should-never-be-stored' }));
  assert.throws(() => store.readForScope(scope), { code: 'INVALID_PROFILE_SETTINGS' });
});
