'use strict';

const VIEWER_FAILED = 70;

function viewerExitCode(code, signal) {
  return code === 0 && (signal === null || signal === undefined) ? 0 : VIEWER_FAILED;
}

function watchViewerExit(viewer, { isRestarting, onExit }) {
  let settled = false;
  const finish = (code, signal, failed = false) => {
    if (settled) return;
    settled = true;
    // The supervisor owns the existing viewer during a UI-host handoff.
    if (isRestarting()) return;
    onExit(failed ? VIEWER_FAILED : viewerExitCode(code, signal));
  };
  viewer.once('exit', (code, signal) => finish(code, signal));
  // Error objects can contain private paths. Only the fact of failure is used.
  viewer.once('error', () => finish(null, null, true));
}

module.exports = { viewerExitCode, watchViewerExit };
