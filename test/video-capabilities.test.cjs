'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { probeNvdecHevc, videoProfilesFor } = require('../src/core/video-capabilities.cjs');

function successful(_program, args, options) {
  assert.equal(_program, 'ffmpeg');
  assert.equal(options.timeout, 8000); assert.equal(options.maxBuffer, 128 * 1024);
  assert.equal(options.killSignal, 'SIGKILL');
  assert.equal(args[args.indexOf('-c:v') + 1], 'hevc_cuvid');
  assert.equal(args[args.indexOf('-hwaccel') + 1], 'cuda');
  assert.equal(args[args.indexOf('-hwaccel_output_format') + 1], 'cuda');
  assert.equal(args[args.indexOf('-frames:v') + 1], '2');
  const format = args[args.indexOf('-vf') + 1].includes('p010le') ? 'p010le' : 'nv12';
  return { status: 0, signal: null, stdout: 'frame=2\nprogress=end\n', stderr: 'Stream #0:0 -> #0:0 (hevc (hevc_cuvid) -> wrapped_avframe (native))\n[graph input] w:3840 h:2160 pixfmt:cuda tb:1/25\n[Parsed_showinfo_2 @ 0x1234] n: 0 pts:0 fmt:' + format + ' cl:left s:3840x2160 i:P\n' };
}

test('default profiles preserve the seven H264 profiles without probing', () => {
  const profiles = videoProfilesFor();
  assert.equal(profiles.length, 7); assert.ok(Object.isFrozen(profiles));
  assert.ok(profiles.every(value => value.includes('h264')));
});

test('both bounded CUDA decodes are required for SDR level50 profile advertisement', () => {
  let calls = 0;
  const proof = probeNvdecHevc({ runner(...args) { calls++; return successful(...args); } });
  assert.equal(calls, 2); assert.ok(Object.isFrozen(proof));
  assert.deepEqual(proof, { schemaVersion: 1, hevcMain: true, hevcMain10: true, maxLevel: 50, reason: 'NVDEC_HEVC_VERIFIED' });
  const profiles = videoProfilesFor('h264-hevc', proof);
  assert.equal(profiles.length, 17); assert.ok(Object.isFrozen(profiles));
  assert.ok(profiles.includes('hevc-main10-L50-dash-cenc'));
  assert.ok(profiles.every(value => !/L51|prk|hdr|dv/.test(value)));
});

test('missing executable, timeout, output overflow and thrown runner fail closed', () => {
  for (const [code, reason] of [['ENOENT', 'DECODER_UNAVAILABLE'], ['ETIMEDOUT', 'PROBE_TIMEOUT'], ['ENOBUFS', 'PROBE_OUTPUT_LIMIT']]) {
    const proof = probeNvdecHevc({ runner: () => ({ error: { code } }) });
    assert.equal(proof.reason, reason); assert.equal(proof.maxLevel, null);
    assert.throws(() => videoProfilesFor('h264-hevc', proof), { code: 'VIDEO_CAPABILITIES_UNVERIFIED' });
  }
  assert.equal(probeNvdecHevc({ runner() { throw Error('private data'); } }).reason, 'PROBE_FAILED');
  assert.equal(probeNvdecHevc({ runner: null }).reason, 'PROBE_FAILED');
});

test('exit success or compiled decoder names alone cannot prove hardware frames', () => {
  const edits = [
    result => { result.status = 1; },
    result => { result.signal = 'SIGKILL'; },
    result => { result.stdout = 'frame=0\nprogress=end\n'; },
    result => { result.stdout = 'frame=2\nprogress=continue\n'; },
    result => { result.stderr = result.stderr.replace('3840x2160', '1920x1080'); },
    result => { result.stderr = result.stderr.replace('pixfmt:cuda', 'pixfmt:yuv420p'); },
    result => { result.stderr = result.stderr.replace('hevc (hevc_cuvid)', 'hevc (native)'); },
    result => { result.stderr = result.stderr.replace(/fmt:(nv12|p010le)/, 'fmt:yuv420p'); },
    result => { result.stdout = 'x'.repeat(128 * 1024 + 1); },
  ];
  for (const edit of edits) {
    const proof = probeNvdecHevc({ runner(...args) { const result = successful(...args); edit(result); return result; } });
    assert.equal(proof.hevcMain, false); assert.equal(proof.hevcMain10, false); assert.equal(proof.maxLevel, null);
  }
});

test('partial Main10 failure and incomplete external proof cannot enable HEVC mode', () => {
  const proof = probeNvdecHevc({ runner(...args) { const result = successful(...args); if (args[1].join(' ').includes('p010le')) result.status = 1; return result; } });
  assert.equal(proof.hevcMain, true); assert.equal(proof.hevcMain10, false);
  for (const value of [undefined, proof, { ...proof, hevcMain10: true }, { schemaVersion: 1, hevcMain: true, hevcMain10: true, maxLevel: 51, reason: 'NVDEC_HEVC_VERIFIED' }]) assert.throws(() => videoProfilesFor('h264-hevc', value), { code: 'VIDEO_CAPABILITIES_UNVERIFIED' });
  assert.throws(() => videoProfilesFor('auto'), { code: 'VIDEO_PROFILE_MODE' });
});

test('optional real NVDEC decode uses the bundled synthetic SDR fixtures', { skip: process.env.NETFLIX_TV_TEST_NVDEC !== '1' }, () => {
  assert.deepEqual(probeNvdecHevc(), { schemaVersion: 1, hevcMain: true, hevcMain10: true, maxLevel: 50, reason: 'NVDEC_HEVC_VERIFIED' });
});
