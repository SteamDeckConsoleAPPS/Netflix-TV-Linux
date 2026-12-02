import { readdirSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '..');
const files = [];
function visit(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'build', 'dist', '.local', '.runtime', 'private'].includes(e.name)) continue;
    const path = resolve(dir, e.name);
    if (e.isDirectory()) visit(path);
    else if (['.mjs', '.cjs', '.js'].includes(extname(path))) files.push(path);
  }
}
visit(root);
for (const path of files) {
  const result = spawnSync(process.execPath, ['--check', path], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log(`Checked ${files.length} JavaScript files.`);
