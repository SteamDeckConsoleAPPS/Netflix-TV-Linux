'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { classifyDecryptFailure: classify, cdmDecryptFailureReporter: reporter } = require('../src/runtime/cdm-decrypt-diagnostic.cjs');
const context = { trackKind: 'video', playerIndex: 2, fragmentOrdinal: 7 };
test('all seven exact native status values retain only numeric enum', () => {
  for (let i=0;i<7;i++) { const r=classify(Buffer.from('Decrypt status '+i),context); assert.equal(r.classification,'NATIVE_DECRYPT_STATUS'); assert.equal(r.nativeStatus,i); assert.equal(r.trackKind,'video'); assert.equal(r.fragmentOrdinal,7); }
});
test('known parser enum, init and size failures are fixed categories', () => {
  assert.deepEqual(classify('CENC_GROUP_INDEX',context),{ classification:'CENC_METADATA_REJECTED',...context,cencCode:'CENC_GROUP_INDEX' });
  assert.equal(classify('noinit',context).classification,'NATIVE_INIT_MISSING');
  assert.equal(classify('tamanho decriptado inesperado',context).classification,'DECRYPTED_SIZE_MISMATCH');
});
test('unknown secret-bearing, padded and oversized errors cannot enter report', () => {
  for (const value of [Buffer.from('Decrypt status 2' + String.fromCharCode(10)), Buffer.from('Decrypt status 2' + String.fromCharCode(13,10)), 'token-secret', 'Decrypt status 2 token-secret', 'Decrypt status 7', 'Decrypt status 02', 'Decrypt status 2\n', 'CENC_FAKE_SECRET', Buffer.alloc(1000,65), {}, null]) {
    const r=classify(value,{...context, token:'token-secret',url:'https://private',key:'private-key'});
    assert.equal(r.classification,'UNCLASSIFIED'); assert.equal(JSON.stringify(r).includes('secret'),false); assert.deepEqual(Object.keys(r).sort(),['classification','fragmentOrdinal','playerIndex','trackKind']);
  }
});
test('context is allowlisted and bounded', () => { const r=classify('noinit',{trackKind:'secret',playerIndex:Infinity,fragmentOrdinal:-1}); assert.equal(r.trackKind,'unknown');assert.equal(r.playerIndex,null);assert.equal(r.fragmentOrdinal,null); });
test('report writes atomically mode0600, rejects unsafe directories and stores no raw error', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdm-diagnostic-'));fs.chmodSync(dir,0o700);
  try {
    reporter(dir,2)('token-secret',context);
    const file=path.join(dir,'media-cdm-decrypt-failure-2.json');const raw=fs.readFileSync(file,'utf8');const r=JSON.parse(raw);
    assert.equal(r.classification,'UNCLASSIFIED');assert.equal(raw.includes('token-secret'),false);assert.equal(fs.statSync(file).mode&0o777,0o600);assert.deepEqual(fs.readdirSync(dir),['media-cdm-decrypt-failure-2.json']);
    fs.unlinkSync(file);fs.chmodSync(dir,0o755);reporter(dir,2)('Decrypt status 2',context);assert.equal(fs.existsSync(file),false);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('SET_INIT exact categories preserve native parser and validation failures', () => {
  const { classifyInitFailure } = require('../src/runtime/cdm-decrypt-diagnostic.cjs');
  const ctx = {trackKind:'video',playerIndex:1,initOrdinal:2,ipcStatus:1};
  const r = classifyInitFailure(Buffer.from('CENC_MULTI_SAMPLE_DESCRIPTION_UNSUPPORTED'),ctx);
  assert.deepEqual(r,{classification:'CENC_METADATA_REJECTED',...ctx,cencCode:'CENC_MULTI_SAMPLE_DESCRIPTION_UNSUPPORTED'});
  for(let i=0;i<7;i++) { const st=classifyInitFailure('InitializeVideoDecoder status '+i,ctx);assert.equal(st.nativeStatus,i);assert.equal(st.classification,'NATIVE_VIDEO_INIT_STATUS'); }
  for(const raw of ['Decrypt status 2','InitializeVideoDecoder status 7','InitializeVideoDecoder status 2'+String.fromCharCode(10),'token-secret','CENC_SECRET',Buffer.alloc(1000,65)]) {
    const st=classifyInitFailure(raw,{...ctx,token:'token-secret'});assert.equal(st.classification,'UNCLASSIFIED');assert.equal(JSON.stringify(st).includes('secret'),false);
  }
});
test('first SET_INIT failure survives subsequent init failures and later DECRYPT noinit', () => {
  const { cdmInitFailureReporter } = require('../src/runtime/cdm-decrypt-diagnostic.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdm-init-diagnostic-'));fs.chmodSync(dir,0o700);
  try {
    const init=cdmInitFailureReporter(dir,2);const ctx={trackKind:'video',playerIndex:2,initOrdinal:1,ipcStatus:1};
    init('CENC_MULTI_SAMPLE_DESCRIPTION_UNSUPPORTED',ctx);
    const initFile=path.join(dir,'media-cdm-init-failure-2.json');const before=fs.readFileSync(initFile,'utf8');
    init('CENC_SCHEME_UNSUPPORTED',{...ctx,initOrdinal:3});
    reporter(dir,2)('noinit',context);
    assert.equal(fs.readFileSync(initFile,'utf8'),before);
    assert.equal(JSON.parse(before).phase,'SET_INIT');assert.equal(JSON.parse(before).cencCode,'CENC_MULTI_SAMPLE_DESCRIPTION_UNSUPPORTED');assert.equal(fs.statSync(initFile).mode&0o777,0o600);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'media-cdm-decrypt-failure-2.json'),'utf8')).classification,'NATIVE_INIT_MISSING');
    assert.equal(fs.readdirSync(dir).some(f=>f.includes('.tmp-')),false);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
