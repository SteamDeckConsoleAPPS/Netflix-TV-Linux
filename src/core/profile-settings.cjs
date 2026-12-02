'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { fail } = require('./errors.cjs');

const SCHEMA = 'netflix-tv-profile-settings-v1';
const PROFILE_HINTS = new Set(['ProfileAddHint', 'ProfileAddItem']);
function digest(value) { return createHash('sha256').update(value).digest('hex'); }
function cookieScopeHash(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return null;
  const values = ['NetflixId', 'SecureNetflixId'].map(name => scope[name] ?? '');
  if (values.some(value => typeof value !== 'string' || value.length > 131072) || values.every(value => !value)) return null;
  return digest(JSON.stringify(['netflix-tv-cookie-scope-v1', ...values]));
}
function validGuid(value) { return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !/[\x00-\x1f]/.test(value); }
function validRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === 'cookieScopeHash,isKids,profileHash,schema' && value.schema === SCHEMA &&
    /^[a-f0-9]{64}$/.test(value.cookieScopeHash) && /^[a-f0-9]{64}$/.test(value.profileHash) && typeof value.isKids === 'boolean';
}
function outcome(reason, extra = {}) { return { reason, verified: false, restartRequired: false, staged: false, ...extra }; }

class ProfileSettingsStore {
  constructor(directory) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) fail('UNSAFE_PROFILE_SETTINGS', 'An explicit private profile-settings directory is required.');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_PROFILE_SETTINGS', 'Profile settings require an owned private directory.');
    this.directory = directory;
    this.file = path.join(directory, 'profile-settings.json');
  }
  read() {
    let descriptor;
    try { descriptor = fs.openSync(this.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      fail('UNSAFE_PROFILE_SETTINGS', 'Private profile settings could not be opened safely.');
    }
    try {
      const stat = fs.fstatSync(descriptor);
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > 4096 || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_PROFILE_SETTINGS', 'Private profile settings have unsafe ownership, permissions or size.');
      let value;
      try { value = JSON.parse(fs.readFileSync(descriptor, 'utf8')); } catch { fail('INVALID_PROFILE_SETTINGS', 'Private profile settings are invalid.'); }
      if (!validRecord(value)) fail('INVALID_PROFILE_SETTINGS', 'Private profile settings have an invalid schema.');
      return Object.freeze(value);
    } finally { fs.closeSync(descriptor); }
  }
  readForScope(scope) {
    const hash = cookieScopeHash(scope);
    if (!hash) return null;
    const record = this.read();
    return record?.cookieScopeHash === hash ? record : null;
  }
  write(record) {
    if (!validRecord(record)) fail('INVALID_PROFILE_SETTINGS', 'Private profile settings have an invalid schema.');
    const temporary = path.join(this.directory, `.profile-settings-${process.pid}-${randomBytes(12).toString('hex')}`);
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      fs.writeFileSync(descriptor, JSON.stringify(record));
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor); descriptor = undefined;
      fs.renameSync(temporary, this.file);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  stage({ scope, currentProfile, userAccount, profilesSummaryRequest, pendingStatus, userSettings, injected = false } = {}) {
    const hash = cookieScopeHash(scope);
    if (!hash) return outcome('cookie-scope-unavailable');
    const items = profilesSummaryRequest?.summary?.items;
    if (!Array.isArray(items) || items.length > 64) return outcome('profile-summary-unavailable');
    const profiles = items.filter(item => item && !PROFILE_HINTS.has(item.guid));
    if (profiles.some(item => typeof item.isCurrent !== 'boolean')) return outcome('profile-active-state-unknown');
    const active = profiles.filter(item => item.isCurrent === true);
    if (active.length !== 1) return outcome('active-profile-not-unique');
    const profile = active[0];
    if (typeof profile.isKidsProfile !== 'boolean') return outcome('profile-mode-unknown');
    if (![profile.guid, currentProfile?.guid, userAccount?.guid].every(validGuid)) return outcome('profile-identity-unavailable');
    if (profile.guid !== currentProfile.guid || profile.guid !== userAccount.guid) return outcome('profile-identity-mismatch');
    if (pendingStatus?.inSync !== true || (pendingStatus.pendingProfile && pendingStatus.pendingProfile.guid !== profile.guid)) return outcome('profile-sync-pending');
    if (!userSettings || typeof userSettings !== 'object' || Array.isArray(userSettings)) return outcome('user-settings-unavailable');
    const record = { schema: SCHEMA, cookieScopeHash: hash, profileHash: digest(JSON.stringify(['netflix-tv-active-profile-v1', profile.guid])), isKids: profile.isKidsProfile };
    const defined = userSettings.isKids !== undefined;
    let injectedMatchesProfile = false;
    if (injected) {
      if (!validRecord(injected)) return outcome('injection-provenance-mismatch');
      injectedMatchesProfile = injected.profileHash === record.profileHash && injected.isKids === record.isKids;
      const retainsInjectedValue = defined && userSettings.isKids === injected.isKids;
      // The service may replace or clear our provisional field on a genuine
      // profile switch. Its new defined value must match the verified profile.
      // A stale feature graph is refreshed by restart, never by rewriting it.
      if (defined && !retainsInjectedValue) {
        if (typeof userSettings.isKids !== 'boolean') return outcome('service-setting-mode-unknown');
        if (userSettings.isKids !== record.isKids) return outcome('service-profile-mode-mismatch');
      }
      if (retainsInjectedValue && injectedMatchesProfile) {
        const cached = this.read();
        if (!cached || JSON.stringify(cached) !== JSON.stringify(record)) this.write(record);
        return outcome('verified-injected-setting', { verified: true });
      }
      if (!defined && injectedMatchesProfile) return outcome('cached-setting-not-applied');
    } else if (defined) {
      if (typeof userSettings.isKids !== 'boolean') return outcome('service-setting-mode-unknown');
      return userSettings.isKids === record.isKids ? outcome('verified-service-setting', { verified: true }) : outcome('service-profile-mode-mismatch');
    }
    const cached = this.read();
    if (cached && cached.cookieScopeHash === record.cookieScopeHash && cached.profileHash === record.profileHash && cached.isKids === record.isKids) return injected && !injectedMatchesProfile ? outcome('restart-required', { restartRequired: true }) : outcome('cached-setting-not-applied');
    this.write(record);
    return outcome('restart-required', { restartRequired: true, staged: true });
  }
}

module.exports = { ProfileSettingsStore, cookieScopeHash, SCHEMA };
