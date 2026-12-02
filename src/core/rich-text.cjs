'use strict';

const MAX_TEXT = 65536;
const MAX_DEPTH = 32;
const ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '…', bull: '•' });
const TAGS = new Set(['b', 'strong', 'i', 'em', 'small', 'smaller', 'large', 'larger', 'span', 'br']);
const COLOR = /^#[a-f\d]{6}(?:[a-f\d]{2})?$/i;

function decodeEntities(value) {
  return value.replace(/&(#x[a-f\d]{1,6}|#\d{1,7}|[a-z]{2,12});/gi, (whole, entity) => {
    if (entity[0] !== '#') return ENTITIES[entity.toLowerCase()] ?? whole;
    const point = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : whole;
  });
}

// This is a bounded text-style grammar, never an HTML document or executable DOM.
function parseRichText(value) {
  const source = String(value ?? '').slice(0, MAX_TEXT);
  const base = { scale: 1, bold: false, italic: false, color: null };
  const stack = [{ tag: '', style: base }], runs = [];
  const append = text => {
    if (!text) return;
    const style = stack[stack.length - 1].style;
    const previous = runs[runs.length - 1];
    if (previous && previous.scale === style.scale && previous.bold === style.bold && previous.italic === style.italic && previous.color === style.color) previous.text += text;
    else runs.push({ text, ...style });
  };
  let position = 0;
  for (const match of source.matchAll(/<\/?[a-z][^<>]{0,255}>/gi)) {
    append(decodeEntities(source.slice(position, match.index)));
    position = match.index + match[0].length;
    const tagMatch = /^<(\/?)([a-z][a-z\d:-]*)([^<>]*)>$/i.exec(match[0]);
    if (!tagMatch) continue;
    const closing = Boolean(tagMatch[1]), tag = tagMatch[2].toLowerCase();
    if (!TAGS.has(tag)) continue;
    if (closing) {
      const index = stack.findLastIndex(entry => entry.tag === tag);
      if (index > 0) stack.length = index;
      continue;
    }
    if (tag === 'br') { append('\n'); continue; }
    if (stack.length >= MAX_DEPTH) continue;
    const style = { ...stack[stack.length - 1].style };
    if (tag === 'b' || tag === 'strong') style.bold = true;
    if (tag === 'i' || tag === 'em') style.italic = true;
    // Gibbon's relative-size labels use a bounded compatibility scale.
    if (tag === 'small' || tag === 'smaller') style.scale = Math.max(0.5, style.scale * 0.8);
    if (tag === 'large' || tag === 'larger') style.scale = Math.min(2, style.scale * 1.2);
    if (tag === 'span') {
      const color = /(?:^|\s)color\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/]+))/i.exec(tagMatch[3]);
      const selected = color && (color[1] ?? color[2] ?? color[3]);
      if (selected && COLOR.test(selected)) style.color = selected.toLowerCase();
    }
    stack.push({ tag, style });
  }
  append(decodeEntities(source.slice(position)));
  return { text: runs.map(run => run.text).join(''), runs };
}

function prepareRichTextRequest(request) {
  if (!request.rich) return { ...request, textLayoutVersion: 2 };
  const parsed = parseRichText(request.text);
  return { ...request, text: parsed.text, textRuns: parsed.runs, rich: false, richTextVersion: 1, textLayoutVersion: 2 };
}

module.exports = { parseRichText, prepareRichTextRequest, decodeEntities, MAX_TEXT };
