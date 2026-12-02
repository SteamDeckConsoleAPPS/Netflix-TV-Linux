'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { AppError } = require('./errors.cjs');
const { requireFrameDirectory } = require('./paths.cjs');

const RELOAD_REASONS = new Set(['login', 'logout', 'retry', 'msl']);
function reloadRequest(message) {
  if (!message || message.type !== 'netflix-tv-reload' || !RELOAD_REASONS.has(message.reason)) return null;
  if (!Number.isSafeInteger(message.viewerPid) || message.viewerPid < 0) return null;
  return { reason: message.reason, viewerPid: message.viewerPid };
}

function stopNativeHelper(plan, pid, name) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || !plan.env.NETFLIX_TV_NATIVE_DIR) return;
  try {
    const processDirectory = '/proc/' + pid;
    if (process.getuid && fs.statSync(processDirectory).uid !== process.getuid()) return;
    if (fs.readlinkSync(processDirectory + '/exe') !== path.join(plan.env.NETFLIX_TV_NATIVE_DIR, name)) return;
    process.kill(pid, 'SIGTERM');
  } catch {}
}

function superviseCompatibility(plan, options = {}) {
  return new Promise((resolve, reject) => {
    let child, settled = false, stopping = false, killTimer, viewerPid = 0, restarts = 0;
    let stderrBytes = 0, stopReason = null;
    const recentReloads = [];
    const deadline = options.seconds > 0 ? Date.now() + options.seconds * 1000 : null;
    const cleanup = () => {
      clearTimeout(timer); clearTimeout(killTimer);
      process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
      options.signal?.removeEventListener('abort', stop);
      stopNativeHelper(plan, viewerPid, 'scene_viewer');
      try { stopNativeHelper(plan, Number(fs.readFileSync(path.join(plan.runtimeDirectory, 'gibbon-cdmhost.pid'), 'utf8')), 'cdmhost'); } catch {}
      try { fs.rmSync(requireFrameDirectory(plan.env), { recursive: true, force: true }); } catch {}
    };
    const finish = (error, code, signal) => {
      if (settled) return;
      settled = true; cleanup();
      if (error) reject(error);
      else resolve({ exitCode: stopReason === 'stderr-limit' ? 2 : code, signal, hostRestarts: restarts, stopReason });
    };
    function stop() {
      if (settled || stopping) return;
      stopping = true;
      if (!stopReason) stopReason = 'requested';
      if (!child) { finish(null, 0, null); return; }
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child?.kill('SIGKILL'), 3000);
      killTimer.unref();
    }
    const timer = deadline ? setTimeout(() => { stopReason = 'deadline'; stop(); }, Math.max(0, deadline - Date.now()) + 5000) : undefined;
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    options.signal?.addEventListener('abort', stop, { once: true });
    function start(env) {
      if (stopping || settled) return;
      let requested;
      try { child = spawn(plan.executable, plan.args, { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }); }
      catch (error) { finish(error); return; }
      const current = child;
      current.stderr.on('data', chunk => {
        stderrBytes += chunk.length;
        if (stderrBytes > 1024 * 1024 && !stopping) { stopReason = 'stderr-limit'; stop(); }
      });
      current.on('message', message => {
        if (message?.type === 'netflix-tv-viewer' && Number.isSafeInteger(message.viewerPid) && message.viewerPid > 1) viewerPid = message.viewerPid;
        const request = reloadRequest(message);
        if (request && !requested && !stopping) { requested = request; viewerPid = request.viewerPid; }
      });
      current.once('error', error => finish(error));
      // The surviving viewer may still hold this host's stderr pipe open.
      // Its descriptor must not delay the next host until the viewer closes.
      current.once('exit', (code, signal) => {
        if (settled) return;
        if (!stopping && requested && code === 0 && !signal && (!deadline || Date.now() < deadline)) {
          const now = Date.now();
          while (recentReloads.length && recentReloads[0] < now - 30000) recentReloads.shift();
          if (recentReloads.length >= 8) { finish(new AppError('RUNTIME_RELOAD_LIMIT', 'The TV runtime restarted too frequently.')); return; }
          recentReloads.push(now); restarts++;
          const next = { ...plan.env, VIEWER_PID: String(requested.viewerPid || ''), FAKELOGIN: '', MSLRETRY: requested.reason === 'msl' ? String((Number(env.MSLRETRY) || 0) + 1) : '' };
          delete next.INJECT;
          if (deadline) next.PROFEXIT = String(Math.max(1, deadline - now));
          start(next); return;
        }
        finish(null, code, signal);
      });
    }
    if (options.signal?.aborted) stop(); else start(plan.env);
  });
}

module.exports = { superviseCompatibility, reloadRequest };
