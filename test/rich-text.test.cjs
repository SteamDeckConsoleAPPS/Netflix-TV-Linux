'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseRichText, prepareRichTextRequest, MAX_TEXT } = require('../src/core/rich-text.cjs');

const episode = 'S1 E1  <smaller><span color="#ffffff66">●</span></smaller>  The God Who Destroys';

test('episode metadata preserves visible text and the smaller translucent separator', () => {
  const parsed = parseRichText(episode);
  assert.equal(parsed.text, 'S1 E1  ●  The God Who Destroys');
  assert.deepEqual(parsed.runs[1], { text: '●', scale: 0.8, bold: false, italic: false, color: '#ffffff66' });
  assert.equal(parsed.runs[2].scale, 1);
  assert.equal(parsed.runs[2].color, null);
});

test('nested bold, italic and color restore their enclosing style', () => {
  const { runs, text } = parseRichText('<b>Ένα <i>δύο</i><span color="#aabbcc"> τρία</span> τέσσερα</b> τέλος');
  assert.equal(text, 'Ένα δύο τρία τέσσερα τέλος');
  assert.equal(runs[1].italic, true);
  assert.equal(runs[2].bold, true);
  assert.equal(runs[2].italic, false);
  assert.equal(runs[2].color, '#aabbcc');
  assert.equal(runs.at(-1).bold, false);
});

test('line breaks, Greek and entities decode once without reparsing encoded markup', () => {
  const parsed = parseRichText('Λουπέν&nbsp;&bull;&nbsp;Επεισόδιο &#49;<br/>A &amp; B &lt;b&gt;λόγος&lt;/b&gt; &#x1f3ac;');
  assert.equal(parsed.text, 'Λουπέν • Επεισόδιο 1\nA & B <b>λόγος</b> 🎬');
  assert.ok(parsed.runs.every(run => !run.bold));
  assert.equal(parseRichText('&#0; &#xD800; &#1114112; &unknown;').text, '&#0; &#xD800; &#1114112; &unknown;');
});

test('unknown tags and executable-looking attributes never execute or become styling', () => {
  globalThis.__richTextExecuted = false;
  const parsed = parseRichText('<script>globalThis.__richTextExecuted=true</script><img src="https://invalid/" onerror="run()"><span onclick="run()" color="javascript:run()">safe</span><b123>plain</b123>');
  assert.equal(globalThis.__richTextExecuted, false);
  assert.equal(parsed.text, 'globalThis.__richTextExecuted=truesafeplain');
  assert.ok(parsed.runs.every(run => !run.bold && run.color === null));
  delete globalThis.__richTextExecuted;
});

test('malformed nesting and deep input remain bounded text', () => {
  assert.equal(parseRichText('<b>Α<i>Β</b>Γ</i>').text, 'ΑΒΓ');
  assert.equal(parseRichText('2 < 3 and unfinished <span color="red"').text, '2 < 3 and unfinished <span color="red"');
  assert.equal(parseRichText('x'.repeat(MAX_TEXT + 100)).text.length, MAX_TEXT);
  const deep = parseRichText('<smaller>'.repeat(100) + 'μικρό' + '</smaller>'.repeat(100));
  assert.equal(deep.text, 'μικρό');
  assert.ok(deep.runs[0].scale >= 0.5);
});

test('both helper operations consume the same parsed run model and versioned cache key', () => {
  const measure = prepareRichTextRequest({ op: 'measure', text: episode, rich: true, size: 27 });
  const raster = prepareRichTextRequest({ op: 'txt', text: episode, rich: true, size: 27 });
  assert.deepEqual(measure.textRuns, raster.textRuns);
  assert.equal(measure.text, raster.text);
  assert.equal(measure.rich, false);
  assert.equal(measure.textLayoutVersion, 2);
  const literal = prepareRichTextRequest({ text: '<b>literal</b>', rich: false });
  assert.equal(literal.text, '<b>literal</b>');
  assert.equal(literal.textRuns, undefined);
});

const hostSource = fs.readFileSync(require.resolve('../src/runtime/host.cjs'), 'utf8');
test('actual measurement cache distinguishes options when native API takes a string', () => {
  const start = hostSource.indexOf('function measureTextSync(text, opts){');
  const end = hostSource.indexOf('function measureTextSync0(text, opts){', start);
  const context = { __E: {}, fontEpoch: 0, fontReg: [], measFast: new Map(),
    measureTextSync0(_text, options) { return { width: options.size, height: 1 }; } };
  vm.createContext(context);
  vm.runInContext(hostSource.slice(start, end), context);
  assert.equal(context.measureTextSync('title', { size: 10 }).width, 10);
  assert.equal(context.measureTextSync('title', { size: 30 }).width, 30);
});

test('actual raster parameter bridge parses rich text and forwards truncation', () => {
  const start = hostSource.indexOf('function textParams(n){');
  const end = hostSource.indexOf('\nlet syncH = null;', start);
  const context = { __E: {}, prepareRichTextRequest, sceneScale: () => 1, num: (value, fallback) => value ?? fallback,
    LSP: () => undefined, fontsFor: () => undefined, padOf: () => ({ l: 0, r: 0, t: 0, b: 0 }) };
  vm.createContext(context);
  vm.runInContext(hostSource.slice(start, end), context);
  const params = context.textParams({ __p: { text: episode, width: 400, height: 40 },
    textStyle: { richText: true, size: 27, maxLines: 1, truncation: 'ellipsis' } });
  assert.equal(params.text, 'S1 E1  ●  The God Who Destroys');
  assert.equal(params.truncation, 'ellipsis');
  assert.equal(params.textRuns.length, 3);
  assert.equal(params.w, 400);
});
