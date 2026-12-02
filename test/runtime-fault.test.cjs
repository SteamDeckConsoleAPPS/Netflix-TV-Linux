'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeRuntimeFault } = require('../src/core/runtime-fault.cjs');
test('nested runtime faults retain code locations and contract names without payloads', () => {
  const cause = new TypeError('nrdp.device.readConfig is not a function');
  cause.stack = 'TypeError: nrdp.device.readConfig is not a function\n at run (darwinBootstrap.js:29:401)\nhttps://service.invalid/?token=PRIVATE-VALUE';
  const outer = { type: 'StartupError', innerError: cause, account: 'PRIVATE-ACCOUNT', body: 'PRIVATE-PAYLOAD' };
  outer.cause = outer;
  const result = summarizeRuntimeFault([outer]);
  assert.equal(result.type, 'TypeError');
  assert.equal(result.missingMethod, 'nrdp.device.readConfig');
  assert.deepEqual(result.frames, [{ script: 'darwinBootstrap.js', line: 29, column: 401 }]);
  assert.ok(result.types.includes('StartupError'));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|service\.invalid|token/);
});
test('original DetailedError debug/nativeError envelope and prettyStack arrays retain safe classification', () => {
  const result = summarizeRuntimeFault([{ code: 'RenderingException', debug: { message: 'A runtime failed', account: 'PRIVATE-ACCOUNT', nativeError: { name: 'TypeError', message: "Cannot read properties of undefined (reading 'dependencies')", stack: ['tvui.foundation.906b0e0249354a1546eb.js:28:412 - render', 'darwinMain.99d71a773c4145889923.js:67:31 - startup'] } }, cause: { code: 'BootstrapError', debug: { token: 'PRIVATE-TOKEN' } } }, 'PRIVATE-TRACE-AREA']);
  assert.equal(result.type, 'TypeError');
  assert.ok(result.types.includes('RenderingException'));
  assert.equal(result.missingProperty, 'dependencies');
  assert.equal(result.actionable, true);
  assert.deepEqual(result.inputKinds, ['object', 'string']);
  assert.ok(result.recognizedFields.includes('nativeError'));
  assert.deepEqual(result.frames.map(frame => frame.script), ['tvui.foundation.906b0e0249354a1546eb.js', 'darwinMain.99d71a773c4145889923.js']);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|account|token|failed|TRACE/);
});
test('original Console serialized error envelope is inspected without retaining its message or extra fields', () => {
  const serialized = 'BOOT: ' + JSON.stringify({ code: 'EnvironmentInitError', debug: { nativeError: { name: 'ReferenceError', message: 'nrdp.device.readConfig is not a function', stack: ['urql.b71bd6f44b3605b79720.js:11:712 - boot'] }, account: 'PRIVATE-NAME', body: 'PRIVATE-PAYLOAD' } });
  const result = summarizeRuntimeFault([serialized, 'NATIVE']);
  assert.ok(result.types.includes('EnvironmentInitError'));
  assert.equal(result.type, 'ReferenceError');
  assert.equal(result.missingMethod, 'nrdp.device.readConfig');
  assert.equal(result.frames[0].script, 'urql.b71bd6f44b3605b79720.js');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|BOOT|NATIVE|account|body/);
});
test('plain UI log cannot impersonate an actionable exception and only bounded shape metadata is retained', () => {
  const result = summarizeRuntimeFault(['UI initialization pending', { account: 'PRIVATE-ACCOUNT', payload: 'PRIVATE-PAYLOAD' }, false]);
  assert.equal(result.actionable, false);
  assert.deepEqual(result.inputKinds, ['string', 'object', 'boolean']);
  assert.deepEqual(result.recognizedFields, []);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|pending|account|payload/);
});
test('exact original six-argument NRDP validation diagnostic is identified without option or metadata values', () => {
  const result = summarizeRuntimeFault([{ errors: { buildID: ['PRIVATE-BUILD'], envAndCmdLine: ['PRIVATE-OPTION-ONE', 'PRIVATE-OPTION-TWO'] }, metadata: { credential: 'PRIVATE-CREDENTIAL' } }, 'NRDP_BUILD_VALIDATION', 'nrdp_build_validation', undefined, true, true]);
  assert.equal(result.diagnostic, 'nrdp-build-validation');
  assert.equal(result.actionable, false);
  assert.deepEqual(result.validationCounts, { buildID: 1, envAndCmdLine: 2 });
  assert.deepEqual(result.inputKinds, ['object', 'string', 'string', 'undefined', 'boolean', 'boolean']);
  assert.deepEqual(result.recognizedFields, ['errors']);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|credential|metadata|OPTION/);
});
