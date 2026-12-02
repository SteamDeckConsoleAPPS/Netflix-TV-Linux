#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readConfig, validateConfig } = require('../core/config.cjs');
const { VerifiedBundle } = require('../core/bundle.cjs');
const { TvRuntime } = require('../core/runtime.cjs');
const { launchCompatibility } = require('../core/compatibility-launch.cjs');
const { appPaths } = require('../core/paths.cjs');
const HELP = `Netflix TV/Console App for Linux — development runtime\n\nUsage: node src/app/main.cjs [options]\n  --help                     Show this help\n  --check                    Report prerequisites without loading external assets\n  --config FILE              Read local JSON configuration\n  --bundle-manifest FILE     Load a SHA-256 verified original script bundle\n  --ca-file FILE             Explicit application-only CA certificate bundle\n  --seconds N                Bound a test run to N seconds (default: until window closes)\n  --assets-dir DIR           External original UI, fonts and boot configuration
  --native-dir DIR           Built native helper directory
  --build-id ID              Explicit UI generation (default 20261016_37301)
  --ui-mode MODE             service (default) or guarded modern TV navigation
  --video-decoder MODE       software (default) or try nvdec for compressed video
  --frame-format FORMAT      rgba (default) or i420 GPU conversion for CDM frames
  --video-codecs SET         h264 (default) or experimental h264-hevc with NVDEC probe
  --diagnostic               Use the separate native-contract diagnostic engine
  --screenshot FILE          Capture the actual native window to a private PPM
  --snapshot-frames N        Native frame capture delay (default 900)
  --display-backend NAME     x11 or wayland (automatic; X11 preferred)
  --headless                 Run without opening a native window\n\nThe TV backend requires external assets and native helpers. Playback and quality depend on the service and runtime.\n`;
function parseArgs(argv) {
  const values = {}; let config;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--diagnostic') { values.backend = 'diagnostic'; values.headless = true; if (values.seconds === undefined) values.seconds = 25; continue; }
    if (arg === '--check') { values.check = true; continue; }
    if (arg === '--headless') { values.headless = true; continue; }
    const keys = { '--config': 'config', '--profile': 'profile', '--bundle-manifest': 'bundleManifest', '--ca-file': 'caFile', '--seconds': 'seconds', '--assets-dir': 'assetsDir', '--native-dir': 'nativeDir', '--build-id': 'buildId', '--screenshot': 'screenshot', '--snapshot-frames': 'snapshotFrames', '--display-backend': 'displayBackend', '--test-input': 'testInput', '--ui-mode': 'uiMode', '--video-decoder': 'videoDecoder', '--frame-format': 'frameFormat', '--video-codecs': 'videoCodecs' };
    if (!(arg in keys) || i + 1 >= argv.length) throw Object.assign(new Error('Invalid command line. Use --help.'), { code: 'ARGUMENTS' });
    const value = argv[++i];
    if (arg === '--config') config = value;
    else values[keys[arg]] = ['--seconds','--snapshot-frames'].includes(arg) ? Number(value) : value;
  }
  const check = !!values.check; delete values.check;
  const defaultConfig = path.join(appPaths().config, 'config.json');
  if (!config && fs.existsSync(defaultConfig)) config = defaultConfig;
  return { ...validateConfig({ ...(config ? readConfig(config) : {}), ...values }), check };
}
async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) { process.stdout.write(HELP); return 0; }
  if (args.check) {
    console.log(JSON.stringify({ application: 'Netflix TV/Console App for Linux', stage: 'development', node: process.version, paths: appPaths(), externalAssetsRequired: true, nativeRendererIntegrated: true, playbackCheck: 'not-performed' }, null, 2));
    return 0;
  }
  if (args.backend === 'tv') { const report = await launchCompatibility(args); console.log(JSON.stringify(report, null, 2)); return report.exitCode === 0 ? 0 : 2; }
  if (!args.bundleManifest) throw Object.assign(new Error('A verified bundle manifest is required. Use --help.'), { code: 'BUNDLE_REQUIRED' });
  const bundle = new VerifiedBundle(args.bundleManifest);
  const runtime = new TvRuntime(bundle, args);
  let failure;
  const close = () => runtime.close();
  process.once('SIGINT', close); process.once('SIGTERM', close);
  try {
    runtime.evaluate();
    await new Promise(resolve => { const timer = setTimeout(resolve, args.seconds * 1000); const check = setInterval(() => { if (runtime.closed) { clearTimeout(timer); clearInterval(check); resolve(); } }, 50); timer.unref?.(); runtime.lifecycle.onClose(() => { clearTimeout(timer); clearInterval(check); resolve(); }); });
  } catch (error) { failure = error.code || error.name || 'RUNTIME_ERROR'; }
  finally {
    runtime.close(); process.removeListener('SIGINT', close); process.removeListener('SIGTERM', close);
    console.log(JSON.stringify({ ...runtime.summary(), failure: failure || null, status: failure ? 'native-contract-incomplete' : 'diagnostic-finished' }, null, 2));
  }
  return failure ? 2 : 0;
}
if (require.main === module) main().then(code => { process.exitCode = code; }, error => { console.error(JSON.stringify({ error: error.code || 'STARTUP_ERROR', message: error.code ? error.message : 'Startup failed.' })); process.exitCode = 2; });
module.exports = { main, parseArgs, HELP };
