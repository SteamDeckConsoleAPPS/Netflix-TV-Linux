'use strict';
const { EventEmitter } = require('node:events');
const { fail } = require('./errors.cjs');
class Widget extends EventEmitter {
  constructor(properties = {}) { super(); this.properties = { ...properties }; this.children = []; this.parent = null; }
  addChild(child, index = this.children.length) {
    if (!(child instanceof Widget) || child === this) fail('INVALID_WIDGET', 'Invalid scene child.');
    for (let cursor = this; cursor; cursor = cursor.parent) if (cursor === child) fail('INVALID_WIDGET', 'Scene cycles are not allowed.');
    child.remove(); this.children.splice(Math.max(0, Math.min(index, this.children.length)), 0, child); child.parent = this; return child;
  }
  appendChild(child) { return this.addChild(child); }
  insertBefore(child, reference) { const i = this.children.indexOf(reference); return this.addChild(child, i < 0 ? this.children.length : i); }
  removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) { this.children.splice(i, 1); child.parent = null; } return child; }
  remove() { if (this.parent) this.parent.removeChild(this); }
  addEventListener(name, callback) { this.on(name, callback); }
  removeEventListener(name, callback) { this.off(name, callback); }
}
class Scene extends EventEmitter {
  constructor() { super(); this.width = 1280; this.height = 720; this.widget = null; this.renderer = null; }
  attach(renderer) { if (!renderer || typeof renderer.render !== 'function') fail('INVALID_RENDERER', 'Renderer must implement render.'); this.renderer = renderer; }
  update() { if (!this.renderer) fail('NATIVE_RENDERER_REQUIRED', 'A native scene renderer is not attached.'); return this.renderer.render(this.widget, { width: this.width, height: this.height }); }
  makeWidget(properties) { return new Widget(properties); }
}
for (const name of ['x', 'y', 'width', 'height', 'color', 'opacity', 'visible', 'scale', 'cornerRadius', 'text']) Object.defineProperty(Widget.prototype, name, { get() { return this.properties[name]; }, set(value) { this.properties[name] = value; }, configurable: true, enumerable: true });
module.exports = { Scene, Widget };
