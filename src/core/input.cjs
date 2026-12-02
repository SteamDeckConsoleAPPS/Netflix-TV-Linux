'use strict';
const { EventEmitter } = require('node:events');
const KEYS = Object.freeze({ left: 37, up: 38, right: 39, down: 40, enter: 13, back: 8, search: 84, pause: 19, l1: 102, r1: 103 });
class Input extends EventEmitter {
  dispatch(name, pressed, repeat = false) {
    if (!(name in KEYS) || typeof pressed !== 'boolean') return false;
    this.emit('key', { type: 'key', time: Date.now(), data: { code: KEYS[name], type: pressed ? 'press' : 'release', uiEvent: `key.${name}`, repeat: !!repeat, modifiers: [], text: '' } }); return true;
  }
  text(codepoint) {
    if (!Number.isInteger(codepoint) || codepoint < 32 || codepoint > 0x10ffff || codepoint >= 0xd800 && codepoint <= 0xdfff) return false;
    this.emit('text', String.fromCodePoint(codepoint)); return true;
  }
}
module.exports = { Input, KEYS };
