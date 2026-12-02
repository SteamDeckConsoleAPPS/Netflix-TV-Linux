import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs';
import { resolve, dirname, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { VerifiedBundle, relativeScript } = require('../src/core/bundle.cjs');
const { appPaths, ensurePrivateDirectory } = require('../src/core/paths.cjs');
const hosts = new Set(['assets.nflxext.com', 'secure.netflix.com']);
export function validateCatalog(c) {
  const base = new URL(c.baseUrl);
  if (c.schema !== 'netflix-tv-bundle-v1' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(c.id || '') || base.protocol !== 'https:' || !hosts.has(base.hostname) || base.port || base.username || base.password || base.search || base.hash || !base.pathname.endsWith('/release/')) throw new Error('Invalid release catalog.');
  if (!relativeScript(c.entry) || !Array.isArray(c.files) || !c.files.length || c.files.length > 512) throw new Error('Invalid release file list.');
  const seen = new Set(); let total = 0;
  for (const f of c.files) {
    if (!relativeScript(f.path) || !/^[a-f0-9]{64}$/.test(f.sha256 || '') || !Number.isSafeInteger(f.bytes) || f.bytes < 1 || f.bytes > 16 * 1024 * 1024 || seen.has(f.path)) throw new Error('Invalid file record.');
    seen.add(f.path); total += f.bytes;
  }
  if (!seen.has(c.entry) || total > 128 * 1024 * 1024) throw new Error('Release exceeds its declared bounds.');
  return c;
}
export async function fetchBundle(catalog, outputParent, transport = fetch) {
  const c = validateCatalog(catalog);
  ensurePrivateDirectory(outputParent);
  const target = join(outputParent, c.id);
  if (existsSync(target)) throw new Error('Release directory already exists; it was left unchanged.');
  const temp = mkdtempSync(join(outputParent, '.bundle-'));
  try {
    for (const f of c.files) {
      const url = new URL(f.path, c.baseUrl);
      if (!url.href.startsWith(c.baseUrl)) throw new Error('File leaves selected release.');
      const response = await transport(url.href, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15000) });
      if (!response.ok || !response.body) throw new Error('Script download failed.');
      const parts = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > f.bytes) throw new Error('Script exceeds declared size.');
        parts.push(Buffer.from(chunk));
      }
      const bytes = Buffer.concat(parts);
      if (size !== f.bytes || createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new Error('Script digest does not match the catalog.');
      const file = join(temp, f.path); mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    }
    const manifest = join(temp, 'manifest.json');
    writeFileSync(manifest, JSON.stringify(c, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const verified = new VerifiedBundle(manifest);
    renameSync(temp, target);
    return { manifest: join(target, 'manifest.json'), ...verified.summary() };
  } catch (error) { rmSync(temp, { recursive: true, force: true }); throw error; }
}
async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--help')) { console.log('Usage: node scripts/fetch-bundle.mjs --catalog FILE [--output DIRECTORY]\nDownloads only the exact HTTPS scripts and SHA-256 digests in the selected release catalog.'); return; }
  const options = {};
  for (let i = 0; i < args.length; i += 2) { if (!['--catalog', '--output'].includes(args[i]) || !args[i + 1]) throw new Error('Invalid arguments.'); options[args[i]] = args[i + 1]; }
  if (!options['--catalog']) throw new Error('A release catalog is required.');
  const parent = resolve(options['--output'] || join(appPaths().data, 'bundles'));
  const project = resolve(import.meta.dirname, '..'); const inside = relative(project, parent);
  if (inside === '' || (!inside.startsWith('..' + sep) && !inside.startsWith(sep) && !inside.startsWith('.runtime' + sep) && inside !== '.runtime')) throw new Error('Keep runtime assets outside the source tree, or under ignored .runtime/.');
  const result = await fetchBundle(JSON.parse(readFileSync(resolve(options['--catalog']), 'utf8')), parent);
  console.log(JSON.stringify(result, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(() => { console.error('Bundle download failed; no partial release was installed.'); process.exitCode = 2; });
