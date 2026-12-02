'use strict';
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { Lifecycle } = require('./lifecycle.cjs');
const { Scene, Widget } = require('./scene.cjs');
const { Input } = require('./input.cjs');
const { Network } = require('./network.cjs');
const { createNetworkBridge } = require('./network-bridge.cjs');
const { fail } = require('./errors.cjs');
class TvRuntime {
  constructor(bundle, options = {}) {
    this.bundle = bundle; this.lifecycle = new Lifecycle(); this.scene = new Scene(); this.input = new Input();
    this.loaded = []; this.unknown = new Set(); this.events = []; this.errors = []; this.closed = false;
    const report = code => { if (this.errors.length < 32) this.errors.push(String(code).slice(0, 100)); };
    this.network = options.network || new Network({ caFile: options.caFile });
    this.bridge = createNetworkBridge(this.network, this.lifecycle.timeout.bind(this.lifecycle), report);
    this.lifecycle.onClose(() => this.bridge.close());
    const scene = this.scene;
    const gibbonScene = { get width() { return scene.width; }, get height() { return scene.height; }, get _widget() { return scene.widget; }, set _widget(value) { scene.widget = value; }, update: () => scene.update() };
    const gibbon = {
      Widget, scene: gibbonScene, makeWidget: properties => scene.makeWidget(properties),
      get location() { return new URL(bundle.entry, bundle.baseUrl).href; },
      addEventListener: (type, callback) => this.input.on(type, callback),
      removeEventListener: (type, callback) => this.input.off(type, callback),
      loadScript: (request, callback) => {
        try { const selected = this.bundle.resolve(typeof request === 'string' ? request : request.url); this.evaluate(selected.name); this.lifecycle.timeout(() => callback && callback(undefined, { statusCode: 200 }), 0); }
        catch (error) { report(error.code || 'SCRIPT_EVALUATION'); this.lifecycle.timeout(() => callback && callback(error), 0); }
      },
      loaded: () => { if (!this.scene.renderer) fail('NATIVE_RENDERER_REQUIRED', 'Original UI reported loaded before a renderer was attached.'); this.events.push('original-ui-loaded'); }
    };
    const native = {
      mono: () => Math.floor(performance.now() * 1000),
      gibbon, network: this.bridge,
      log: { trace() {}, debug() {}, info() {}, warn() {}, error: () => report('ORIGINAL_UI_ERROR') }
    };
    const nrdp = new Proxy(native, { get: (target, key) => {
      if (key in target) return target[key];
      if (typeof key === 'string' && this.unknown.size < 256) this.unknown.add(`nrdp.${key}`);
      return undefined;
    } });
    const guarded = callback => (...args) => { try { return callback(...args); } catch (error) { report(error.code || error.name || 'CALLBACK_ERROR'); } };
    const globals = {
      nrdp, TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, AbortSignal,
      performance: { now: () => performance.now() },
      console: Object.freeze({ log() {}, info() {}, warn() {}, debug() {}, error: () => report('SCRIPT_CONSOLE_ERROR') }),
      setTimeout: (callback, ms, ...args) => this.lifecycle.timeout(guarded(callback), ms, ...args),
      clearTimeout: timer => this.lifecycle.clear(timer),
      setInterval: (callback, ms, ...args) => this.lifecycle.interval(guarded(callback), ms, ...args),
      clearInterval: timer => this.lifecycle.clear(timer),
      queueMicrotask: callback => queueMicrotask(() => { if (!this.closed) guarded(callback)(); })
    };
    globals.window = globals; globals.self = globals; globals.global = globals;
    // The VM is an execution context, not a security sandbox. Run only reviewed, verified scripts.
    this.context = vm.createContext(globals, { name: 'Netflix TV application', codeGeneration: { strings: false, wasm: false } });
  }
  evaluate(name = this.bundle.entry) {
    if (this.closed) fail('RUNTIME_CLOSED', 'Runtime is closed.');
    const selected = this.bundle.resolve(name);
    const script = new vm.Script(selected.code, { filename: selected.name, displayErrors: false });
    const result = script.runInContext(this.context, { timeout: 5000, displayErrors: false });
    if (!this.loaded.includes(selected.name)) this.loaded.push(selected.name);
    return result;
  }
  summary() { return { bundle: this.bundle.summary(), loadedScripts: this.loaded.slice(), unsupportedContracts: [...this.unknown].sort(), errors: this.errors.slice(), events: this.events.slice(), rendererAttached: !!this.scene.renderer, authenticated: false, protectedPlaybackObserved: false, closed: this.closed }; }
  close() { if (this.closed) return; this.closed = true; this.lifecycle.close(); this.input.removeAllListeners(); }
}
module.exports = { TvRuntime };
