'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readUiBuildMetadata, alignUiBuildMetadata } = require('../src/core/ui-build-metadata.cjs');
test('a different UI generation retains its actual compiled build metadata', () => {
  const metadata = readUiBuildMetadata('({APP_VERSION:"UI-release-20261127_54832-gibbon-r100-darwinql",UI_VERSION:"UI-release-20261127_54832-gibbon-sapphire-darwinql",UI_SEM_VER:"54832.0.0"})', '20261127_54832');
  const policy = { ui: { hashvalue: 'unchanged' }, uibootdata: { tvui: { truthInputs: '{"userSettings":{"isKids":true}}', tvuiData: { env: { APP_VERSION: 'older', REGION: 'unchanged' }, accountState: 'unchanged' } } } };
  const result = alignUiBuildMetadata(policy, metadata);
  assert.equal(result.uibootdata.tvui.tvuiData.env.APP_VERSION, metadata.APP_VERSION);
  assert.equal(result.uibootdata.tvui.tvuiData.env.REGION, 'unchanged');
  assert.equal(result.uibootdata.tvui.truthInputs, policy.uibootdata.tvui.truthInputs);
  assert.equal(result.ui.hashvalue, policy.ui.hashvalue);
  assert.equal(policy.uibootdata.tvui.tvuiData.env.APP_VERSION, 'older');
  const serialized = alignUiBuildMetadata({ uibootdata: { tvui: { tvuiData: JSON.stringify(policy.uibootdata.tvui.tvuiData) } } }, metadata);
  assert.equal(JSON.parse(serialized.uibootdata.tvui.tvuiData).env.APP_VERSION, metadata.APP_VERSION);
  assert.throws(() => readUiBuildMetadata('({APP_VERSION:"UI-release-20261016_37301-gibbon-r100-darwinql"})', '20261127_54832'), { code: 'UI_BUILD_METADATA_MISMATCH' });
});
