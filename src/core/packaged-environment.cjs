'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Only the packaged Node executable may select the fixed bundled tool paths.
// Arbitrary PATH, Python or loader settings from the desktop are not forwarded.
function packagedEnvironment(env = process.env, executable = process.execPath) {
  if (env.NETFLIX_TV_MACOS_RESOURCES) {
    const root = fs.realpathSync(env.NETFLIX_TV_MACOS_RESOURCES);
    if (fs.realpathSync(executable) !== path.join(root, 'bin/node')) throw Object.assign(new Error('Invalid macOS packaged runtime.'), {code:'PACKAGED_RUNTIME_INVALID'});
    return {NETFLIX_TV_MACOS_RESOURCES:root, PATH:`${root}/bin:/usr/bin:/bin`,
      PYTHONHOME:path.join(root,'python'), PYTHONPATH:path.join(root,'python/lib/python3.13/site-packages'), PYTHONDONTWRITEBYTECODE:'1'};
  }
  if (!env.NETFLIX_TV_APPDIR) return {};
  const root = fs.realpathSync(env.NETFLIX_TV_APPDIR);
  if (fs.realpathSync(executable) !== path.join(root, 'usr/bin/node')) {
    throw Object.assign(new Error('Invalid packaged runtime.'), { code: 'PACKAGED_RUNTIME_INVALID' });
  }
  const lib = path.join(root, 'usr/lib');
  let fontConfig = path.join(root, 'etc/fonts/fonts.conf');
  if (env.NETFLIX_TV_FONTCONFIG_FILE) {
    const file = path.resolve(env.NETFLIX_TV_FONTCONFIG_FILE), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Object.assign(new Error('Invalid packaged font configuration.'), {code:'PACKAGED_RUNTIME_INVALID'});
    fontConfig = file;
  }
  return {
    NETFLIX_TV_APPDIR: root,
    PATH: `${root}/usr/bin:/usr/local/bin:/usr/bin:/bin`,
    LD_LIBRARY_PATH: `${lib}:${lib}/x86_64-linux-gnu`,
    PYTHONHOME: path.join(root, 'usr'),
    PYTHONPATH: path.join(root, 'usr/lib/python3/dist-packages'),
    FONTCONFIG_FILE: fontConfig,
    FONTCONFIG_PATH: path.join(root, 'etc/fonts'),
    SSL_CERT_FILE: path.join(root, 'etc/ssl/certs/ca-certificates.crt'),
    CURL_CA_BUNDLE: path.join(root, 'etc/ssl/certs/ca-certificates.crt')
  };
}
module.exports = { packagedEnvironment };
