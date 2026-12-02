'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { decodeHttpContent, MAX_DECODED_BYTES, SUPPORTED_CONTENT_ENCODINGS } = require('../src/core/http-content.cjs');

const payload = Buffer.from(JSON.stringify({ data: { rows: ['Shows', 'Ταινίες', '🎬'] } }));

test('identity preserves exact bytes and the original Buffer', () => {
  for (const encoding of [undefined, null, '', '  ', 'identity', 'IDENTITY']) assert.equal(decodeHttpContent(payload, encoding), payload);
});

test('gzip, Brotli and standard deflate recover UTF-8 service JSON', () => {
  for (const [encoding, compress] of [['gzip', zlib.gzipSync], ['br', zlib.brotliCompressSync], ['deflate', zlib.deflateSync], ['X-GZip', zlib.gzipSync]]) {
    const encoded = compress(payload);
    assert.notDeepEqual(encoded, payload);
    assert.deepEqual(decodeHttpContent(encoded, encoding), payload);
    assert.deepEqual(JSON.parse(decodeHttpContent(encoded, encoding).toString('utf8')), JSON.parse(payload.toString('utf8')));
  }
});

test('multiple content encodings are removed in the reverse application order', () => {
  const encoded = zlib.brotliCompressSync(zlib.gzipSync(payload));
  assert.deepEqual(decodeHttpContent(encoded, ' gzip, BR '), payload);
  assert.deepEqual(decodeHttpContent(zlib.gzipSync(payload), 'identity, gzip'), payload);
});

test('unsupported or malformed encodings are rejected without treating their bytes as JSON', () => {
  for (const encoding of ['unknown', 'gzip,unknown', 'gzip,,br']) assert.throws(() => decodeHttpContent(payload, encoding), { code: 'UNSUPPORTED_CONTENT_ENCODING' });
  for (const encoding of ['gzip', 'deflate', 'br']) assert.throws(() => decodeHttpContent(payload, encoding), { code: 'HTTP_CONTENT_DECODE_FAILED' });
});

test('identity and compressed expansion cannot exceed the 32 MiB decoded limit', () => {
  const oversized = Buffer.alloc(MAX_DECODED_BYTES + 1, 0x41);
  assert.throws(() => decodeHttpContent(oversized, 'identity'), { code: 'HTTP_CONTENT_TOO_LARGE' });
  const compressed = zlib.gzipSync(oversized);
  assert.ok(compressed.length < 65536);
  assert.throws(() => decodeHttpContent(compressed, 'gzip'), { code: 'HTTP_CONTENT_TOO_LARGE' });
});

test('zstd is supported and advertised only when this Node runtime provides its decoder', () => {
  const available = typeof zlib.zstdDecompressSync === 'function';
  assert.equal(SUPPORTED_CONTENT_ENCODINGS.includes('zstd'), available);
  if (available && typeof zlib.zstdCompressSync === 'function') assert.deepEqual(decodeHttpContent(zlib.zstdCompressSync(payload), 'zstd'), payload);
  else if (!available) assert.throws(() => decodeHttpContent(payload, 'zstd'), { code: 'UNSUPPORTED_CONTENT_ENCODING' });
});
