'use strict';
const FIELDS = ['APP_VERSION', 'UI_VERSION', 'UI_SEM_VER', 'STARTUP_KEY', 'BUGSNAG_CORRELATION_VERSION'];
function readUiBuildMetadata(source, build) {
  if (!/^\d{8}_\d{4,8}$/.test(build)) throw new TypeError('Invalid UI build.');
  const metadata = {};
  for (const field of FIELDS) {
    const values = [...source.matchAll(new RegExp('\\b' + field + ':"([^"\\\\]{1,220})"', 'g'))].map(match => match[1]);
    if (new Set(values).size !== 1) continue;
    metadata[field] = values[0];
  }
  if (!metadata.APP_VERSION?.startsWith('UI-release-' + build + '-')) throw Object.assign(new Error('Bootstrap metadata does not match the selected release.'), { code: 'UI_BUILD_METADATA_MISMATCH' });
  return Object.freeze(metadata);
}
function alignUiBuildMetadata(policy, metadata) {
  const tvui = policy?.uibootdata?.tvui;
  if (!tvui || !metadata?.APP_VERSION) return policy;
  const serialized = typeof tvui.tvuiData === 'string';
  let data;
  try { data = serialized ? JSON.parse(tvui.tvuiData) : tvui.tvuiData; } catch { return policy; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return policy;
  const adjusted = { ...data, env: { ...data.env, ...metadata } };
  return { ...policy, uibootdata: { ...policy.uibootdata, tvui: { ...tvui, tvuiData: serialized ? JSON.stringify(adjusted) : adjusted } } };
}
module.exports = { readUiBuildMetadata, alignUiBuildMetadata };
