'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { superviseCompatibility } = require('./compatibility-supervisor.cjs');
const { appPaths, ensurePrivateDirectory, createRunDirectory, createFrameDirectory } = require('./paths.cjs');
const { fail } = require('./errors.cjs');
const { STREAMING_POOL_BYTES } = require('./media-budget.cjs');
function ownedDirectory(directory) {
  const resolved = path.resolve(directory); const stat = fs.lstatSync(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) fail('UNSAFE_ASSETS', 'External assets must be in an owned regular directory.');
  return resolved;
}
function prepareCompatibility(options) {
  const selectedAssets = options.assetsDir || process.env.NETFLIX_TV_ASSETS_DIR;
  if (!selectedAssets) fail('ASSETS_REQUIRED', 'Select external UI assets with --assets-dir or local configuration.');
  const assets = ownedDirectory(selectedAssets);
  const native = ownedDirectory(options.nativeDir || process.env.NETFLIX_TV_NATIVE_DIR || path.resolve(__dirname, '../../build/native'));
  const build = options.buildId || '20261016_37301';
  if (!/^\d{8}_\d{4,8}$/.test(build)) fail('INVALID_BUILD', 'Invalid external UI build selection.');
  const uiMode = options.uiMode || 'service';
  if (!['service', 'modern'].includes(uiMode)) fail('INVALID_CONFIG', 'uiMode must be service or modern.');
  const videoDecoder = options.videoDecoder || 'software', frameFormat = options.frameFormat || 'rgba';
  if (!['software', 'nvdec'].includes(videoDecoder) || !['rgba', 'i420'].includes(frameFormat)) fail('INVALID_CONFIG', 'Invalid video decoder or frame format.');
  const videoCodecs = options.videoCodecs || 'h264';
  if (!['h264', 'h264-hevc'].includes(videoCodecs) || (videoCodecs === 'h264-hevc' && videoDecoder !== 'nvdec')) fail('INVALID_CONFIG', 'Experimental HEVC requires the explicit nvdec decoder setting.');
  for (const relative of [`tvui/apps/gibbontvui/${build}/release/darwinBootstrap.js`, 'boot/upgrade_policy.json', 'boot/nonmember_policy.txt']) {
    const file = path.join(assets, relative); const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('MISSING_ASSETS', 'Required external UI or boot configuration is missing.');
  }
  for (const name of ['scene_viewer', 'cdmhost']) { const file = path.join(native, name); const stat = fs.lstatSync(file); if (!stat.isFile() || stat.isSymbolicLink() || !(stat.mode & 0o111)) fail('NATIVE_BUILD_REQUIRED', 'Build the native renderer and media host first.'); }
  if (frameFormat === 'i420') {
    const probe = spawnSync(path.join(native, 'scene_viewer'), ['--capabilities'], { encoding: 'utf8', timeout: 1500, maxBuffer: 16384, windowsHide: true });
    let capabilities;
    try { capabilities = JSON.parse(probe.stdout); } catch {}
    if (probe.error || probe.status !== 0 || capabilities?.frameProtocol !== 'NTV1' || !Array.isArray(capabilities.frameFormats) || !capabilities.frameFormats.includes('i420')) fail('FRAME_FORMAT_UNSUPPORTED', 'The selected viewer does not support I420 frames. Rebuild the viewer or select rgba.');
  }
  let codecProbe;
  if (videoCodecs === 'h264-hevc') {
    codecProbe = require('./video-capabilities.cjs').probeNvdecHevc();
    if (!codecProbe.hevcMain || !codecProbe.hevcMain10 || codecProbe.maxLevel !== 50) fail('HEVC_DECODER_UNAVAILABLE', 'The requested HEVC decoder did not pass its actual 4K decode probes. Select h264 to continue.');
  }
  const paths = appPaths();
  const data = ensurePrivateDirectory(path.join(paths.data, 'profiles', options.profile || 'default'));
  ensurePrivateDirectory(path.join(paths.cache, build));
  const state = ensurePrivateDirectory(path.join(paths.state, 'runs'));
  const runtime = createRunDirectory(state);
  fs.writeFileSync(path.join(runtime, 'video-capabilities.json'), JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), videoDecoderRequested: videoDecoder, frameFormat, videoCodecs, streamingBufferBudgetBytes: STREAMING_POOL_BYTES, codecProbe: codecProbe || null, protectedOutputVerified: false }) + '\n', { mode: 0o600, flag: 'wx' });
  const cache = runtime;
  const fonts = ensurePrivateDirectory(path.join(runtime, 'fonts'));
  const suppliedFonts = path.join(assets, 'fonts');
  if (fs.existsSync(suppliedFonts)) for (const entry of fs.readdirSync(suppliedFonts, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ttf|otf|ttc)$/.test(entry.name)) continue;
    const from = path.join(suppliedFonts, entry.name), to = path.join(fonts, entry.name), stat = fs.lstatSync(from);
    if (stat.size > 16 * 1024 * 1024 || stat.isSymbolicLink()) fail('UNSAFE_ASSETS', 'External font exceeds its supported size.');
    if (!fs.existsSync(to)) { fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); fs.chmodSync(to, 0o600); }
  }
  const env = {
    PATH: process.platform === 'darwin' ? [path.dirname(process.execPath), process.env.NETFLIX_TV_TOOLS_BIN, '/opt/homebrew/bin', '/usr/bin', '/bin'].filter(Boolean).join(':') : '/usr/local/bin:/usr/bin:/bin', HOME: data, LANG: process.env.LANG || 'en_US.UTF-8',
    ...require('./packaged-environment.cjs').packagedEnvironment(),
    NETFLIX_TV_ASSETS_DIR: assets, NETFLIX_TV_NATIVE_DIR: native,
    NETFLIX_TV_DATA_DIR: data, NETFLIX_TV_CACHE_DIR: cache,
    NETFLIX_TV_SCRIPT_CACHE_DIR: ensurePrivateDirectory(path.join(paths.cache,'scripts')),
    NETFLIX_TV_RUNTIME_DIR: runtime, NETFLIX_TV_CDM_STORE_DIR: ensurePrivateDirectory(path.join(data, 'cdm-store')),
    NETFLIX_TV_BUILD_ID: build, NETFLIX_TV_UI_MODE: uiMode, TMPDIR: runtime, CDM_SOCK: path.join(runtime, 'cdm.sock'),
    NETFLIX_TV_VIDEO_DECODER: videoDecoder, NETFLIX_TV_FRAME_FORMAT: frameFormat,
    NETFLIX_TV_VIDEO_CODECS: videoCodecs,
    NETFLIX_TV_HEVC_MAIN_VERIFIED: codecProbe?.hevcMain ? '1' : '0',
    NETFLIX_TV_HEVC_MAIN10_VERIFIED: codecProbe?.hevcMain10 ? '1' : '0',
    JAR_FILE: path.join(data, 'cookies.json'), SCENE_FILE: path.join(runtime, 'scene.txt'),
    NODESKTOPENTRY: '1', CDM_OPS: 'none', NETFLIX_TV_TTS: '0', NOIDLEKICK: '1',
    NOSPLASH: '1', WINDOW: options.headless ? '0' : '1',
    NOMSLRETRY: '1', NODE_TLS_REJECT_UNAUTHORIZED: '1', SDL_VIDEODRIVER: options.displayBackend || (process.platform === 'darwin' ? 'cocoa' : 'x11')
  };
  for (const name of ['DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','XAUTHORITY','PULSE_SERVER']) if (process.env[name]) env[name] = process.env[name];
  if (options.seconds > 0) env.PROFEXIT = String(options.seconds * 1000);
  if (options.testInput && /^[0-9]+:(?:left|right|up|down|enter|back)(?:,[0-9]+:(?:left|right|up|down|enter|back))*$/.test(options.testInput)) env.INJECT = options.testInput;
  if (options.caFile) { env.NODE_EXTRA_CA_CERTS = path.resolve(options.caFile); env.CURL_CA_BUNDLE = path.resolve(options.caFile); }
  const cdm = path.join(assets, 'cdm/' + (process.platform === 'darwin' ? 'libwidevinecdm.dylib' : 'libwidevinecdm.so'));
  if (fs.existsSync(cdm)) env.WVCDM_PATH = cdm; else env.NOCDMHOST = '1';
  if (options.screenshot) { env.SNAP = path.resolve(options.screenshot); env.SNAPFRAMES = String(options.snapshotFrames || 900); }
  env.NETFLIX_TV_FRAME_DIR = createFrameDirectory(runtime);
  return { executable: process.execPath, args: [path.resolve(__dirname, '../runtime/host.cjs')], env, runtimeDirectory: runtime, dataDirectory: data, cacheDirectory: cache, assetsDirectory: assets, build };
}
async function launchCompatibility(options) {
  const plan = prepareCompatibility(options);
  const result = await superviseCompatibility(plan, options);
  return {
    backend: 'tv', bundleBuild: plan.build, runtimeDirectory: plan.runtimeDirectory,
    localProfile: options.profile || 'default', loginObserved: null, protectedPlaybackObserved: null,
    ...result,
    framePresent: !!options.screenshot && fs.existsSync(path.resolve(options.screenshot)),
    scenePresent: fs.existsSync(path.join(plan.runtimeDirectory, 'scene.txt'))
  };
}
module.exports = { prepareCompatibility, launchCompatibility };
