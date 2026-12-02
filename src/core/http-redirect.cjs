'use strict';
const { fail } = require('./errors.cjs');

const MAX_HTTP_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie', 'cookie2', 'proxy-authorization']);
const ENTITY_HEADERS = new Set(['content-length', 'content-type', 'content-encoding', 'content-language', 'content-location', 'content-range', 'content-md5', 'transfer-encoding', 'trailer', 'digest', 'expect']);

function serviceUrl(value, base) {
  let url;
  try { url = new URL(value, base); } catch { fail('HTTP_REDIRECT_POLICY', 'Invalid service redirect URL.'); }
  const allowed = /(^|\.)netflix\.com$/.test(url.hostname) || /(^|\.)nflxext\.com$/.test(url.hostname) || /(^|\.)nflxso\.net$/.test(url.hostname);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !allowed) fail('HTTP_REDIRECT_POLICY', 'Only approved HTTPS service redirects are allowed.');
  return url;
}

function nextHttpRedirect({ url, status, location, method = 'GET', headers = {}, body, redirects = 0 } = {}) {
  if (!REDIRECT_STATUS.has(status)) return null;
  if (!Number.isInteger(redirects) || redirects < 0) fail('HTTP_REDIRECT_REQUEST', 'Invalid redirect count.');
  if (redirects >= MAX_HTTP_REDIRECTS) fail('HTTP_REDIRECT_LIMIT', 'HTTP redirect limit reached.');
  if (typeof location !== 'string' || !location.trim()) fail('HTTP_REDIRECT_LOCATION', 'Service redirect has no valid Location.');
  if (typeof method !== 'string' || !/^[A-Za-z]+$/.test(method) || !headers || typeof headers !== 'object' || Array.isArray(headers)) fail('HTTP_REDIRECT_REQUEST', 'Invalid HTTP redirect request.');
  const previous = serviceUrl(url);
  const target = serviceUrl(location, previous);
  const crossOrigin = target.origin !== previous.origin;
  let nextMethod = method.toUpperCase();
  const convertToGet = (status === 303 && nextMethod !== 'HEAD') || ((status === 301 || status === 302) && nextMethod === 'POST');
  if (convertToGet) nextMethod = 'GET';
  const nextHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (lower === 'host' || (crossOrigin && CREDENTIAL_HEADERS.has(lower)) || (convertToGet && ENTITY_HEADERS.has(lower))) continue;
    Object.defineProperty(nextHeaders, name, { value, enumerable: true, writable: true, configurable: true });
  }
  return { url: target.href, method: nextMethod, headers: nextHeaders, body: convertToGet ? undefined : body };
}

module.exports = { nextHttpRedirect, MAX_HTTP_REDIRECTS };
