import { readPlaybackStatus } from '../src/core/playback-status.cjs';

function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/playback-status.mjs --runtime-dir DIRECTORY [--max-age-ms NUMBER]\nReads existing playback metadata only. This diagnostic does not change or unlock stream quality.');
    return;
  }
  let runtimeDir, maxAgeMs;
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index], value = args[index + 1];
    if (!value || !['--runtime-dir', '--max-age-ms'].includes(name)) throw new Error('arguments');
    if (name === '--runtime-dir') { if (runtimeDir !== undefined) throw new Error('arguments'); runtimeDir = value; }
    else { if (maxAgeMs !== undefined || !/^\d+$/.test(value)) throw new Error('arguments'); maxAgeMs = Number(value); }
  }
  console.log(JSON.stringify(readPlaybackStatus(runtimeDir, maxAgeMs === undefined ? {} : { maxAgeMs }), null, 2));
}

try { main(); }
catch (error) {
  const allowed = new Set(['PLAYBACK_RUNTIME_REQUIRED', 'PLAYBACK_RUNTIME_UNAVAILABLE', 'PLAYBACK_RUNTIME_UNSAFE', 'PLAYBACK_STATUS_OPTIONS']);
  console.error(JSON.stringify({ schemaVersion: 1, evidenceOnly: true, error: allowed.has(error.code) ? error.code : 'PLAYBACK_STATUS_ARGUMENTS_OR_READ_FAILED' }));
  process.exitCode = 2;
}
