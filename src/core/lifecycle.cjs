'use strict';
class Lifecycle {
  constructor() { this.closed = false; this.timers = new Map(); this.cleanups = []; }
  timeout(callback, ms = 0, ...args) {
    if (this.closed) return undefined;
    if (this.timers.size >= 4096) throw Object.assign(new Error('Timer limit reached.'), { code: 'TIMER_LIMIT' });
    const timer = setTimeout(() => { this.timers.delete(timer); if (!this.closed) callback(...args); }, Math.max(0, Math.min(Number(ms) || 0, 3600000)));
    this.timers.set(timer, false); return timer;
  }
  interval(callback, ms = 0, ...args) {
    if (this.closed) return undefined;
    if (this.timers.size >= 4096) throw Object.assign(new Error('Timer limit reached.'), { code: 'TIMER_LIMIT' });
    const timer = setInterval(() => { if (!this.closed) callback(...args); }, Math.max(4, Math.min(Number(ms) || 0, 3600000)));
    this.timers.set(timer, true); return timer;
  }
  clear(timer) { if (this.timers.get(timer)) clearInterval(timer); else clearTimeout(timer); this.timers.delete(timer); }
  onClose(callback) { this.cleanups.push(callback); }
  close() { if (this.closed) return; this.closed = true; for (const [timer, repeat] of this.timers) repeat ? clearInterval(timer) : clearTimeout(timer); this.timers.clear(); for (const cleanup of this.cleanups.reverse()) { try { cleanup(); } catch {} } }
}
module.exports = { Lifecycle };
