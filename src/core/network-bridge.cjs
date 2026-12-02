'use strict';
function createNetworkBridge(network, schedule, onError = () => {}) {
  let sequence = 0;
  const pending = new Map();
  return {
    get(options, callback) {
      const id = ++sequence;
      const record = { cancelled: false }; pending.set(id, record);
      let operation;
      try { operation = network.request({ url: options.url, method: options.method || 'GET', headers: options.headers || {}, body: options.body }); }
      catch (error) { operation = Promise.reject(error); }
      operation.then(response => {
        if (record.cancelled) return;
        schedule(() => { if (!record.cancelled && typeof callback === 'function') callback({ id, statusCode: response.statusCode, headers: response.headers, data: response.body.toString('utf8'), errorcode: 'SUCCESS' }); }, 0);
      }, error => {
        onError(error.code || 'NETWORK_ERROR');
        if (record.cancelled) return;
        schedule(() => { if (!record.cancelled && typeof callback === 'function') callback({ id, statusCode: 0, headers: {}, data: '', errorcode: 'NETWORK_ERROR', reason: error.code || 'NETWORK_ERROR' }); }, 0);
      }).finally(() => pending.delete(id));
      return { id, cancel() { record.cancelled = true; } };
    },
    cancel(id) { const record = pending.get(id); if (record) record.cancelled = true; },
    close() { for (const record of pending.values()) record.cancelled = true; pending.clear(); network.close(); }
  };
}
module.exports = { createNetworkBridge };
