'use strict';
const fs = require('node:fs');
const path = require('node:path');
const resources = path.resolve(__dirname, '../../..');
process.umask(0o077);
process.env.NETFLIX_TV_MACOS_RESOURCES = resources;
const { appPaths, ensurePrivateDirectory } = require('../../src/core/paths.cjs');
const { ensureAssets } = require('../bootstrap-assets.cjs');
async function main() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Native macOS ARM64 runtime required.');
  const paths = appPaths();
  const assets = await ensureAssets({destination:path.join(paths.data,'assets/macos-arm64-20261127_54832'),progress:message=>console.log(message)});
  return require('../../src/app/main.cjs').main([
    '--assets-dir', assets.assetsDir, '--build-id',assets.buildId,'--ca-file',assets.caFile,
    '--native-dir',path.join(resources,'app/build/native'),
    '--profile','macos-arm64-new','--ui-mode','modern','--display-backend','cocoa',
    ...process.argv.slice(2)
  ]);
}
main().then(code=>{process.exitCode=code;}).catch(error=>{console.error(error.code || 'MACOS_STARTUP_FAILED',error.message);process.exitCode=1;});
