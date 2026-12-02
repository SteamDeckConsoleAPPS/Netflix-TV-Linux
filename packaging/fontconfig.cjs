'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { ensurePrivateDirectory } = require('../src/core/paths.cjs');
const escape = text => String(text).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function prepareFontConfig(root, cache, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid font config revision');
  ensurePrivateDirectory(cache);
  const file=path.join(cache,`fonts-${revision}.conf`);
  const content=`<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n<dir>${escape(path.join(root,'opt/netflix-tv/src/fonts'))}</dir>\n<dir>/usr/share/fonts</dir><dir>/usr/local/share/fonts</dir>\n<cachedir>${escape(path.join(cache,'font-cache'))}</cachedir>\n<alias><family>sans-serif</family><prefer><family>Noto Sans</family></prefer></alias>\n</fontconfig>\n`;
  try { const stat=fs.lstatSync(file); if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)) throw new Error('Unsafe font configuration'); }
  catch(error) { if(error.code!=='ENOENT') throw error; }
  const temporary=`${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary,content,{mode:0o600,flag:'wx'});fs.renameSync(temporary,file);
  process.env.NETFLIX_TV_FONTCONFIG_FILE=file;
  process.env.FONTCONFIG_FILE=file;
  return file;
}
module.exports={prepareFontConfig};
