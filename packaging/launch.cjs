#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { ensurePrivateDirectory } = require('../src/core/paths.cjs');

function copyNative(root, cache, manifest) {
  if (!/^[a-f0-9]{40}$/.test(manifest.sourceRevision)) throw new Error('Invalid source revision');
  const selected = ensurePrivateDirectory(path.join(cache, 'native', manifest.sourceRevision));
  for (const [name, digest] of Object.entries(manifest.native)) {
    if (!/^[a-zA-Z0-9._-]+$/.test(name) || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid native manifest');
    const source = path.join(root, 'opt/netflix-tv/native', name);
    const bytes = fs.readFileSync(source);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Invalid native file');
    const target = path.join(selected, name);
    let existing;
    try { const stat = fs.lstatSync(target); if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error('Unsafe native cache'); existing = fs.readFileSync(target); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!existing || !existing.equals(bytes)) {
      const temporary = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o700 });
      fs.renameSync(temporary, target);
    }
    fs.chmodSync(target, 0o700);
  }
  return selected;
}

async function main(args = process.argv.slice(2)) {
  const root = fs.realpathSync(process.env.NETFLIX_TV_APPDIR);
  const app = path.join(root, 'opt/netflix-tv');
  const manifest = JSON.parse(fs.readFileSync(path.join(app, 'package-manifest.json'), 'utf8'));
  const channel = manifest.channel === 'hevc' ? 'hevc' : 'main';
  if (args.includes('--help')) {
    console.log(`Netflix TV Linux ${manifest.version} (${channel})\n\n--setup       Download missing external runtime components\n--check       Verify packaged tools without starting Netflix\n--assets-dir PATH  Use an existing owned asset set\n--help        Show help\n\nHEVC is experimental. Its software decoder is probed before use; NVIDIA NVDEC remains an explicit option. Netflix 4K is not established.`);
    return 0;
  }
  const home = require('node:os').homedir();
  const cache = ensurePrivateDirectory(path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'netflix-tv-appimage'));
  require('./fontconfig.cjs').prepareFontConfig(root, cache, manifest.sourceRevision);
  if (args.includes('--check')) {
    const checks = [['node', ['--version']], ['python3', ['-c', 'from PIL import Image,ImageFont; print("Pillow OK")']], ['ffmpeg', ['-version']], ['fc-match', ['-f','%{file}','sans']], [path.join(root, 'opt/netflix-tv/native/scene_viewer'), ['--capabilities']]];
    let okay = true;
    for (const [command, options] of checks) { const result = spawnSync(command, options, { encoding: 'utf8', timeout: 15000 }); const passed=result.status===0&&(command!=='fc-match'||Boolean(result.stdout?.trim())&&fs.existsSync(result.stdout.trim())); console.log(`${path.basename(command)}: ${passed ? 'OK' : 'FAILED'}`); if (!passed) { okay = false; console.error(result.stderr || result.error?.code || 'FONT_NOT_FOUND'); } }
    console.log(JSON.stringify({version:manifest.version,channel,sourceRevision:manifest.sourceRevision,playbackTested:false}));
    return okay ? 0 : 2;
  }
  const data = ensurePrivateDirectory(path.join(process.env.XDG_DATA_HOME || path.join(home, '.local/share'), 'netflix-tv'));
  const directory = ensurePrivateDirectory(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'netflix-tv-appimage'));
  const file = path.join(directory, `${channel}.json`);
  let saved = {};
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Object.assign(new Error('Unsafe saved settings'), {code:'UNSAFE_CONFIG'});
    saved = require('../src/core/config.cjs').readConfig(file);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let assetsDir;
  let caFile;
  const index = args.indexOf('--assets-dir');
  if (index >= 0) { if (!args[index + 1]) throw new Error('Missing asset directory'); assetsDir = path.resolve(args[index + 1]); args.splice(index, 2); }
  if (!assetsDir && saved.assetsDir) assetsDir = saved.assetsDir;
  const destination = path.join(data, 'assets', 'appimage-20261127_54832');
  if (!assetsDir && !fs.existsSync(path.join(destination, 'setup-manifest.json'))) {
    if (process.env.NETFLIX_TV_SETUP_ACCEPT !== '1') {
      const answer = spawnSync(path.join(root, 'usr/bin/netflix-tv-dialog'), ['--question', 'Netflix TV — first run', 'Download the TV interface from Netflix and the playback component from Google?\n\nAn internet connection is required. Account sign-in stays inside Netflix.\n\nGoogle Widevine terms: https://www.google.com/chrome/terms/\nThe downloaded components remain in your local application storage.'], {stdio:'inherit'});
      if (answer.status !== 0) return 1;
    }
  }
  if (!assetsDir) {
    const result = await require('./bootstrap-assets.cjs').ensureAssets({destination,progress:message=>console.log(message)});
    assetsDir = result.assetsDir;
    caFile = result.caFile;
  }
  if (args.includes('--setup')) { console.log('Runtime setup complete. Launch the AppImage to sign in.'); return 0; }
  const nativeDir = copyNative(root, cache, manifest);
  const config = {
    buildId:'20261127_54832', uiMode:'modern', frameFormat:'i420', ...saved,
    assetsDir, nativeDir,
    videoDecoder:'software', videoCodecs:channel === 'hevc' ? 'h264-hevc' : 'h264',
    profile:channel === 'hevc' ? 'hevc-preview' : 'default'
  };
  if (!caFile && fs.existsSync(path.join(assetsDir, 'trust/ca.pem'))) caFile = path.join(assetsDir, 'trust/ca.pem');
  if (caFile) config.caFile = caFile;
  const content = JSON.stringify(config, null, 2)+'\n';
  try { fs.writeFileSync(file, content, {mode:0o600,flag:'wx'}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  // Saved preferences survive updates. Only this invocation's native path is
  // regenerated, since each AppImage revision has its own verified helpers.
  const invocation = fs.mkdtempSync(path.join(cache, 'launch-'));
  const launchFile = path.join(invocation, 'config.json');
  fs.writeFileSync(launchFile, content, {mode:0o600,flag:'wx'});
  try { return await require('../src/app/main.cjs').main(['--config', launchFile, ...args]); }
  finally { fs.rmSync(invocation, {recursive:true,force:true}); }
}
if (require.main === module) main().then(code=>{process.exitCode=code;}, error=>{
  const message = 'Netflix TV could not start. '+(error.code && /^[A-Z0-9_]{1,60}$/.test(error.code) ? error.code : 'SETUP_OR_STARTUP_FAILED')+'\n\nRun the AppImage from a terminal with --setup or --check for details. Existing profiles are preserved.';
  console.error(message);
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) spawnSync(path.join(process.env.NETFLIX_TV_APPDIR,'usr/bin/netflix-tv-dialog'), ['--error','Netflix TV',message], {stdio:'inherit',timeout:120000});
  process.exitCode=2;
});
module.exports = {main,copyNative};
