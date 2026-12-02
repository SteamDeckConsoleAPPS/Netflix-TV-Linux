'use strict';
const https = require('node:https');
const fs = require('node:fs');
const { AppError, fail } = require('./errors.cjs');
function allowedHostname(hostname) { return /(^|\.)netflix\.com$/.test(hostname) || /(^|\.)nflxext\.com$/.test(hostname) || /(^|\.)nflxso\.net$/.test(hostname) || /(^|\.)nflxvideo\.net$/.test(hostname); }
class Network {
  constructor({ caFile, maxRequests = 128, maxTotalBytes = 64 * 1024 * 1024, maxResponseBytes = 8 * 1024 * 1024, timeoutMs = 10000 } = {}) {
    this.ca = caFile ? fs.readFileSync(caFile) : undefined;
    this.maxRequests = maxRequests; this.maxTotalBytes = maxTotalBytes; this.maxResponseBytes = maxResponseBytes; this.timeoutMs = timeoutMs;
    this.requests = 0; this.totalBytes = 0; this.pending = new Set(); this.closed = false;
  }
  request({ url, method = 'GET', headers = {}, body } = {}) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.port && target.port !== '443' || target.username || target.password || !allowedHostname(target.hostname)) fail('NETWORK_POLICY', 'Only official HTTPS service origins are allowed.');
    if (!['GET', 'POST'].includes(method) || !headers || typeof headers !== 'object') fail('NETWORK_POLICY', 'Unsupported request.');
    if (this.closed || ++this.requests > this.maxRequests) fail('NETWORK_LIMIT', 'Network request budget exhausted.');
    const payload = body === undefined ? undefined : Buffer.from(body);
    if (payload && payload.length > 2 * 1024 * 1024) fail('NETWORK_LIMIT', 'Request body exceeds limit.');
    return new Promise((resolve, reject) => {
      let completed = false;
      const finish = (error, value) => { if (completed) return; completed = true; this.pending.delete(req); error ? reject(error) : resolve(value); };
      const req = https.request(target, { method, headers, ca: this.ca, rejectUnauthorized: true }, response => {
        if (response.statusCode >= 300 && response.statusCode < 400) { response.destroy(); return finish(new AppError('REDIRECT_DENIED', 'Service redirects are not followed.')); }
        const chunks = []; let size = 0;
        response.on('data', chunk => {
          size += chunk.length; this.totalBytes += chunk.length;
          if (size > this.maxResponseBytes || this.totalBytes > this.maxTotalBytes) req.destroy(new AppError('NETWORK_LIMIT', 'Response budget exhausted.'));
          else chunks.push(chunk);
        });
        response.once('end', () => finish(null, { statusCode: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
        response.once('error', error => finish(error));
      });
      this.pending.add(req);
      req.setTimeout(this.timeoutMs, () => req.destroy(new AppError('NETWORK_TIMEOUT', 'Service request timed out.')));
      req.once('error', error => finish(error));
      if (payload) req.write(payload); req.end();
    });
  }
  close() { this.closed = true; for (const request of this.pending) request.destroy(new AppError('NETWORK_CLOSED', 'Application closed.')); this.pending.clear(); }
}
module.exports = { Network, allowedHostname };
