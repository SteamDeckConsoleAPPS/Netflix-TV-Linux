'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeCornerRadius, cornerImageCrop } = require('../src/core/corner-radius.cjs');

const host = fs.readFileSync(path.join(__dirname, '../src/runtime/host.cjs'), 'utf8');
const start = host.indexOf('      // Preserve the original rounded-image wrapper');
const end = host.indexOf('      /* avatar de perfil:', start);
assert.ok(start > 0 && end > start, 'actual serializer radius block must remain identifiable');
const actualRadiusBlock = host.slice(start, end);
function serializedRadius(value, { native = false, width = 1190, height = 544, scale = 1, image = {}, inCards = false, card = null } = {}) {
  const lines = ['VIEW 1280 720', `W 0 0 0 ${width} ${height} 000000ff 1 1`];
  const sandbox = { p: { cornerRadius: native ? undefined : value, backgroundImage: image }, w: { radius: native ? value : undefined }, ww: width, hh: height, inCards, card, lines, sceneScale: () => scale, require: name => { assert.equal(name, '../core/corner-radius.cjs'); return { normalizeCornerRadius, cornerImageCrop }; } };
  vm.runInNewContext(actualRadiusBlock + '\nglobalThis.result={cornerShape,kPush,cornerCropToSize};', sandbox);
  return { lines, ...sandbox.result };
}

test('latest inset billboard wrapper emits its real radius and crop-to-size bounds', () => {
  const result = serializedRadius({ cornerRadius: 20, cropOffset: { x: 0, y: 0 }, cropToSize: true }, { scale: 1.5 });
  assert.equal(result.kPush, 30); assert.ok(result.lines.includes('K 30')); assert.ok(result.lines.includes('C 1'));
  assert.equal(result.cornerShape.radius, 20);
});

test('scalar, public mixed corners and lowered native radius remain compatible', () => {
  assert.equal(serializedRadius(8, { scale: 1.5 }).kPush, 12);
  assert.equal(serializedRadius({ topLeft: 2, topRight: 8, bottomLeft: 4, bottomRight: 6 }).kPush, 8);
  assert.equal(serializedRadius({ tl: 2, tr: 8, bl: 4, br: 6 }, { native: true }).kPush, 8);
  const native = serializedRadius(20, { native: true, image: { cropToSize: true } });
  assert.equal(native.kPush, 20); assert.ok(native.lines.includes('C 1'));
  assert.equal(serializedRadius(8, { inCards: true }).kPush, 8);
  assert.equal(serializedRadius({ cornerRadius: 8 }, { inCards: true }).kPush, 8);
});

test('explicit square radius overrides an inherited card radius without an invented fallback', () => {
  const result = serializedRadius(0, { image: { url: 'fixture' }, card: { r: 16, w: 1190, h: 544 } });
  assert.equal(result.kPush, 0);
  assert.ok(result.lines.includes('K 0'));
  assert.ok(!result.lines.includes('K 16'));
});

const effectStart = host.indexOf("      if (w.__effect && w.__effect.name==='styled-rectangle')");
const effectEnd = host.indexOf('      if (__E.LOGODBG)', effectStart);
const dynamicStart = host.indexOf('      if (dynRing) { const hx=');
const dynamicEnd = host.indexOf('\n\n      const lensOnlyBg', dynamicStart);
assert.ok(effectStart > end && effectEnd > effectStart && dynamicStart > effectEnd && dynamicEnd > dynamicStart);

function serializedEffect(radius, { dynamic = false, scale = 1.5, cornerInput, browse = true, avatar = false } = {}) {
  const lines = [];
  const params = { radius, strokeWidth: 3.5, strokeColor: '#ffffffff', fill: '#00000000' };
  const sandbox = { lines, w: { __effect: { name: 'styled-rectangle', params } },
    p: { name: 'FocusRing' }, dynRing: params, cornerInput, ww: 180, hh: 240,
    ANC: ['browse', 'collection'], roundBtn2: false, ringBrowse: browse, avRing: avatar,
    __E: { NOINSH: true }, sceneScale: () => scale,
    num: (value, fallback) => typeof value === 'number' ? value : fallback,
    packColor: value => typeof value === 'string' ? parseInt(value.replace('#', ''), 16) : 0,
    require: name => { assert.equal(name, '../core/corner-radius.cjs'); return { normalizeCornerRadius }; } };
  vm.runInNewContext(host.slice(dynamic ? dynamicStart : effectStart, dynamic ? dynamicEnd : effectEnd), sandbox);
  return Number(lines.find(line => line.startsWith('R ')).split(' ')[1]);
}

test('actual styled focus serializer preserves service radius in Home and avatar contexts', () => {
  assert.equal(serializedEffect(12), 18);
  assert.equal(serializedEffect(12, { avatar: true }), 18);
  assert.equal(serializedEffect(0), 0);
  assert.equal(serializedEffect(undefined, { cornerInput: 20 }), 30);
});

test('actual dynamic focus serializer preserves zero and does not invent an eight-pixel radius', () => {
  assert.equal(serializedEffect(12, { dynamic: true }), 18);
  assert.equal(serializedEffect(0, { dynamic: true }), 0);
  assert.equal(serializedEffect(undefined, { dynamic: true }), 0);
  assert.equal(serializedEffect(undefined, { dynamic: true, cornerInput: 10 }), 15);
});

test('invalid and cyclic radii are bounded and cannot enter the viewer protocol', () => {
  for (const value of [-1, NaN, Infinity, '20', 20000, { cornerRadius: Infinity }, { topLeft: NaN }]) assert.equal(serializedRadius(value).kPush, 0);
  const cycle = {}; cycle.cornerRadius = cycle; assert.equal(serializedRadius(cycle).kPush, 0);
  assert.equal(normalizeCornerRadius(100, 40, 20, 1.5).scaledRadius, 10);
});

test('original cropOffset selects the inset billboard source in layout coordinates', () => {
  const shape = normalizeCornerRadius({ cornerRadius: 20, cropToSize: true, cropOffset: { x: 25, y: 0 } }, 1140, 544);
  assert.deepEqual(cornerImageCrop(shape, {}, { width: 1140, height: 544, sourceWidth: 1190, sourceHeight: 544 }), { x: 25 / 1190, y: 0, width: 1140 / 1190, height: 1 });
});

test('native image offsets are divided by scaled image extent exactly once', () => {
  const shape = normalizeCornerRadius(20, 600, 300);
  const result = cornerImageCrop(shape, { cropToSize: true, sourceOffsetX: 100, sourceOffsetY: 50 }, { width: 600, height: 300, sourceWidth: 400, sourceHeight: 200, imageScale: 2 });
  assert.deepEqual(result, { x: 100 / 800, y: 50 / 400, width: 600 / 800, height: 300 / 400 });
  const override = normalizeCornerRadius({ cornerRadius: 20, cropToSize: true, cropOffset: { x: 0, y: 0 } }, 600, 300);
  assert.equal(cornerImageCrop(override, { sourceOffsetX: 100, sourceOffsetY: 50 }, { width: 600, height: 300, sourceWidth: 400, sourceHeight: 200, imageScale: 2 }).x, 0);
});

test('unknown combined sourceRect and out-of-image crop cases retain the existing image path', () => {
  const shape = normalizeCornerRadius({ cornerRadius: 20, cropToSize: true }, 600, 300);
  const size = { width: 600, height: 300, sourceWidth: 800, sourceHeight: 400 };
  assert.equal(cornerImageCrop(shape, { sourceRect: { x: 0, y: 0, width: 700, height: 400 } }, size), null);
  assert.equal(cornerImageCrop(shape, { sourceOffsetX: -1 }, size), null);
  assert.equal(cornerImageCrop(shape, { sourceOffsetX: 300 }, size), null);
  assert.equal(cornerImageCrop(shape, {}, { ...size, imageScale: Infinity }), null);
});

test('actual image serializer emits bounded crop UV and preserves radius across its fade wrapper', () => {
  const imageStart = host.indexOf('      for (const [obj, bg, wrapFade] of dynRing ?');
  const imageEnd = host.indexOf('      for (const obj of [].concat(w.backgroundImages', imageStart);
  assert.ok(imageStart > end && imageEnd > imageStart);
  const image = { url: 'https://assets.nflxext.com/fixture.png', cropToSize: true };
  const shape = normalizeCornerRadius({ cornerRadius: 20, cropToSize: true, cropOffset: { x: 25, y: 0 } }, 1140, 544);
  const sandbox = { lines: ['W 0 0 0 1140 544 00000000 1 1', 'K 20'], p: { backgroundImage: image, image, name: 'EclipseBillboardBackground' }, w: {}, ww: 1140, hh: 544, depth: 0, dynRing: null, lensOnlyBg: true, lensPrev: null, lensImgOp: 0.5, kPush: 20, cornerShape: shape, cornerCropToSize: true, __E: {}, getImage: () => ({ w: 1190, h: 544, file: 'fixture.rgba' }), fileOf: value => value.file, imgScale: () => 1, num: (value, fallback) => typeof value === 'number' ? value : fallback, require: name => { assert.equal(name, '../core/corner-radius.cjs'); return { cornerImageCrop }; } };
  vm.runInNewContext(host.slice(imageStart, imageEnd), sandbox);
  assert.equal(sandbox.lines.filter(line => line === 'K 20').length, 2);
  assert.ok(sandbox.lines.includes('C 1'));
  const fields = sandbox.lines.find(line => line.startsWith('I fixture.rgba')).split(' ');
  assert.deepEqual(fields.slice(3).map(Number), [25 / 1190, 0, 1140 / 1190, 1]);
});
