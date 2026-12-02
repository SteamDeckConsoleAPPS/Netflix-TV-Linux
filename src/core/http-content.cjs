'use strict';
const zlib = require('node:zlib');

const MAX_DECODED_BYTES = 32 * 1024 * 1024;
const decoders = new Map([
  ['gzip', zlib.gunzipSync],
  ['x-gzip', zlib.gunzipSync],
  ['deflate', zlib.inflateSync],
  ['br', zlib.brotliDecompressSync]
]);
if (typeof zlib.zstdDecompressSync === 'function') decoders.set('zstd', zlib.zstdDecompressSync);
const SUPPORTED_CONTENT_ENCODINGS = Object.freeze(['gzip', 'deflate', 'br', ...(decoders.has('zstd') ? ['zstd'] : [])]);

function failure(code, message) { return Object.assign(new Error(message), { code }); }

function decodeHttpContent(buffer, encoding) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('HTTP content must be a Buffer.');
  if (encoding !== undefined && encoding !== null && typeof encoding !== 'string') throw new TypeError('Content-Encoding must be a string.');
  const encodings = encoding == null || !encoding.trim() ? [] : encoding.split(',').map(value => value.trim().toLowerCase());
  if (encodings.some(value => value !== 'identity' && !decoders.has(value))) throw failure('UNSUPPORTED_CONTENT_ENCODING', 'Unsupported HTTP content encoding.');
  let decoded = buffer;
  try {
    for (const name of encodings.reverse()) {
      if (name !== 'identity') decoded = decoders.get(name)(decoded, { maxOutputLength: MAX_DECODED_BYTES });
      if (decoded.length > MAX_DECODED_BYTES) throw failure('HTTP_CONTENT_TOO_LARGE', 'Decoded HTTP content exceeds 32 MiB.');
    }
  } catch (error) {
    if (error.code === 'HTTP_CONTENT_TOO_LARGE' || error.code === 'ERR_BUFFER_TOO_LARGE') throw failure('HTTP_CONTENT_TOO_LARGE', 'Decoded HTTP content exceeds 32 MiB.');
    throw failure('HTTP_CONTENT_DECODE_FAILED', 'HTTP content could not be decoded.');
  }
  if (decoded.length > MAX_DECODED_BYTES) throw failure('HTTP_CONTENT_TOO_LARGE', 'Decoded HTTP content exceeds 32 MiB.');
  return decoded;
}

module.exports = { decodeHttpContent, MAX_DECODED_BYTES, SUPPORTED_CONTENT_ENCODINGS };
