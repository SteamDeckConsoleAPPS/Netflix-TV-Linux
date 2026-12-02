'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const MAX_OUTPUT = 128 * 1024;
const H264 = Object.freeze(['playready-h264bpl30-dash', 'playready-h264mpl30-dash', 'playready-h264mpl31-dash', 'playready-h264hpl30-dash', 'playready-h264hpl31-dash', 'playready-h264mpl40-dash', 'playready-h264hpl40-dash']);
// Two locally generated black frames, level 5.0 SDR. Encoder SEI was removed.
// These contain no service media, identifiers or DRM material.
const FIXTURES = Object.freeze([
  Object.freeze({ file: 'hevc-main-4k.hevc', format: 'nv12', softwareFormat: 'yuv420p', sha256: 'f21aa4d4acaf1651e3b4b113517d2d8f88eca720417034d15b6b2bf4fa57c08a' }),
  Object.freeze({ file: 'hevc-main10-4k.hevc', format: 'p010le', softwareFormat: 'yuv420p10le', sha256: 'bcefadaf5c9c81646f868e662e2c8badc027cb4679d41cb115dde513a23d8110' }),
]);

function probeOne(fixture, runner, decoder) {
  const file = path.resolve(__dirname, '../../assets/probe', fixture.file);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size < 1 || stat.size > 16384 || crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== fixture.sha256) return 'FIXTURE_INVALID';
  } catch { return 'FIXTURE_INVALID'; }
  let result;
  try {
    const decodeArgs = decoder === 'nvdec'
      ? ['-hwaccel', 'cuda', '-hwaccel_device', '0', '-hwaccel_output_format', 'cuda', '-c:v', 'hevc_cuvid']
      : ['-hwaccel', 'none', '-c:v', 'hevc'];
    const filter = decoder === 'nvdec' ? 'hwdownload,format=' + fixture.format + ',showinfo' : 'showinfo';
    result = runner('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'verbose', '-threads', '2', '-filter_threads', '1', ...decodeArgs, '-i', file, '-map', '0:v:0', '-frames:v', '2', '-an', '-vf', filter, '-progress', 'pipe:1', '-f', 'null', '-'], { encoding: 'utf8', timeout: 8000, maxBuffer: MAX_OUTPUT, killSignal: 'SIGKILL', windowsHide: true });
  } catch { return 'PROBE_FAILED'; }
  if (!result || typeof result !== 'object') return 'PROBE_FAILED';
  if (result.error) {
    if (result.error.code === 'ENOENT') return 'DECODER_UNAVAILABLE';
    if (result.error.code === 'ETIMEDOUT') return 'PROBE_TIMEOUT';
    if (result.error.code === 'ENOBUFS') return 'PROBE_OUTPUT_LIMIT';
    return 'PROBE_FAILED';
  }
  if (result.status !== 0 || result.signal) return 'DECODE_FAILED';
  if (typeof result.stdout !== 'string' || typeof result.stderr !== 'string') return 'DECODE_PROOF_MISSING';
  if (Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > MAX_OUTPUT) return 'PROBE_OUTPUT_LIMIT';
  const frames = [...result.stdout.matchAll(/^frame=\s*(\d+)\s*$/gm)].map(match => Number(match[1]));
  const frame = frames.length ? Math.max(...frames) : 0;
  const format = decoder === 'nvdec' ? fixture.format : fixture.softwareFormat;
  const actualFrame = new RegExp('\\[Parsed_showinfo_\\d+[^\\n]*\\bn:\\s*\\d+[^\\n]*\\bfmt:' + format + '\\b[^\\n]*\\bs:3840x2160\\b');
  const cudaFrame = /\bFormats:\s*Original:\s*cuda\s*\|\s*HW:\s*cuda\b/.test(result.stderr) || /\bw:3840\s+h:2160\s+pixfmt:cuda\b/.test(result.stderr);
  const cuvidMapping = /\(hevc \(hevc_cuvid\)\s*->/.test(result.stderr);
  const nativeMapping = /\(hevc \(native\)\s*->/.test(result.stderr);
  const selectedDecoder = decoder === 'nvdec' ? cudaFrame && cuvidMapping : nativeMapping && !cudaFrame && !cuvidMapping;
  return frame >= 1 && frame <= 2 && /^progress=end\s*$/m.test(result.stdout) && actualFrame.test(result.stderr) && selectedDecoder ? 'VERIFIED' : 'DECODE_PROOF_MISSING';
}

function probeHevcForDecoder(decoder, { runner = spawnSync } = {}) {
  if (!['software', 'nvdec'].includes(decoder)) throw Object.assign(new Error('Unsupported HEVC decoder.'), { code: 'VIDEO_DECODER_MODE' });
  if (typeof runner !== 'function') return Object.freeze({ schemaVersion: 1, decoder, hevcMain: false, hevcMain10: false, maxLevel: null, reason: 'PROBE_FAILED' });
  const main = probeOne(FIXTURES[0], runner, decoder), main10 = probeOne(FIXTURES[1], runner, decoder);
  const success = main === 'VERIFIED' && main10 === 'VERIFIED';
  return Object.freeze({ schemaVersion: 1, decoder, hevcMain: main === 'VERIFIED', hevcMain10: main10 === 'VERIFIED', maxLevel: success ? 50 : null, reason: success ? (decoder === 'nvdec' ? 'NVDEC_HEVC_VERIFIED' : 'SOFTWARE_HEVC_VERIFIED') : main !== 'VERIFIED' ? main : main10 });
}
function probeNvdecHevc(options) { return probeHevcForDecoder('nvdec', options); }
function probeSoftwareHevc(options) { return probeHevcForDecoder('software', options); }
function videoProofFromEnvironment(env = process.env) {
  const decoder = env.NETFLIX_TV_HEVC_DECODER_VERIFIED;
  const matches = ['software', 'nvdec'].includes(decoder) && decoder === env.NETFLIX_TV_VIDEO_DECODER;
  const hevcMain = matches && env.NETFLIX_TV_HEVC_MAIN_VERIFIED === '1';
  const hevcMain10 = matches && env.NETFLIX_TV_HEVC_MAIN10_VERIFIED === '1';
  return Object.freeze({ schemaVersion: 1, decoder: matches ? decoder : null, hevcMain, hevcMain10, maxLevel: hevcMain && hevcMain10 ? 50 : null });
}

function videoProfilesFor(mode = 'h264', proof) {
  if (mode === 'h264') return H264;
  if (mode !== 'h264-hevc') throw Object.assign(new Error('Unsupported video profile mode.'), { code: 'VIDEO_PROFILE_MODE' });
  if (!proof || proof.schemaVersion !== 1 || !['software', 'nvdec'].includes(proof.decoder) || proof.hevcMain !== true || proof.hevcMain10 !== true || proof.maxLevel !== 50) throw Object.assign(new Error('HEVC decoding has not been verified.'), { code: 'VIDEO_CAPABILITIES_UNVERIFIED' });
  const profiles = [...H264];
  for (const codec of ['hevc-main', 'hevc-main10']) for (const level of [30, 31, 40, 41, 50]) profiles.push(codec + '-L' + level + '-dash-cenc');
  return Object.freeze(profiles);
}

module.exports = { probeNvdecHevc, probeSoftwareHevc, probeHevcForDecoder, videoProofFromEnvironment, videoProfilesFor };
