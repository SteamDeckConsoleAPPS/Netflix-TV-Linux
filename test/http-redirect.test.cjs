'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { nextHttpRedirect, MAX_HTTP_REDIRECTS } = require('../src/core/http-redirect.cjs');

const originalUrl = 'https://uiboot.netflix.com/apps/gibbontvui/upgrade_policy?private=fixture';
const payload = Buffer.from('private-body-fixture');

test('only actual redirect statuses produce a redirect plan', () => {
  for (const status of [200, 201, 300, 304, 400, 500]) assert.equal(nextHttpRedirect({ status }), null);
});

test('relative redirects preserve same-origin credentials without mutating the caller', () => {
  const headers = { Cookie: 'private-cookie-fixture', Authorization: 'private-auth-fixture', Host: 'uiboot.netflix.com', Accept: 'application/json' };
  const next = nextHttpRedirect({ url: originalUrl, status: 302, location: '../config', headers });
  assert.equal(next.url, 'https://uiboot.netflix.com/apps/config');
  assert.equal(next.method, 'GET');
  assert.equal(next.headers.Cookie, headers.Cookie);
  assert.equal(next.headers.Authorization, headers.Authorization);
  assert.equal('Host' in next.headers, false);
  assert.equal(headers.Host, 'uiboot.netflix.com');
  assert.notEqual(next.headers, headers);
});

test('301/302 POST and 303 non-HEAD become GET and drop body and entity headers', () => {
  for (const [status, method] of [[301, 'POST'], [302, 'post'], [303, 'PUT'], [303, 'GET']]) {
    const next = nextHttpRedirect({ url: originalUrl, status, location: '/next', method, body: payload, headers: { 'Content-Length': '20', 'content-type': 'application/json', 'CONTENT-ENCODING': 'gzip', 'Transfer-Encoding': 'chunked', Digest: 'private-digest-fixture', Accept: 'application/json' } });
    assert.equal(next.method, 'GET');
    assert.equal(next.body, undefined);
    assert.deepEqual(next.headers, { Accept: 'application/json' });
  }
});

test('307/308, HEAD on 303, and non-POST on 301/302 preserve method and exact body', () => {
  for (const [status, method] of [[307, 'POST'], [308, 'PATCH'], [303, 'HEAD'], [301, 'PUT'], [302, 'HEAD']]) {
    const next = nextHttpRedirect({ url: originalUrl, status, location: '/next', method, body: payload, headers: { 'Content-Type': 'application/json' } });
    assert.equal(next.method, method);
    assert.equal(next.body, payload);
    assert.equal(next.headers['Content-Type'], 'application/json');
  }
});

test('cross-origin approved redirects strip credentials case-insensitively while preserving 307 body', () => {
  for (const target of ['https://www.netflix.com/next', 'https://assets.nflxext.com/next', 'https://api.nflxso.net/next', '//assets.nflxext.com/next']) {
    const next = nextHttpRedirect({ url: originalUrl, status: 307, location: target, method: 'POST', body: payload, headers: { aUthOriZation: 'private-auth-fixture', COOKIE: 'private-cookie-fixture', 'Proxy-Authorization': 'private-proxy-fixture', Cookie2: 'private-legacy-fixture', 'Content-Type': 'application/json', Accept: 'application/json' } });
    assert.equal(next.method, 'POST');
    assert.equal(next.body, payload);
    assert.deepEqual(next.headers, { 'Content-Type': 'application/json', Accept: 'application/json' });
  }
});

test('unapproved, credential-bearing, insecure and nonstandard-port redirects are rejected without URL disclosure', () => {
  for (const target of ['http://uiboot.netflix.com/next', 'https://evilnetflix.com/next', 'https://netflix.com.attacker.test/next', 'https://uiboot.netflix.com:444/next', 'https://user:password@uiboot.netflix.com/next', 'https://cdn.nflxvideo.net/next', 'file:///private']) {
    assert.throws(() => nextHttpRedirect({ url: originalUrl, status: 302, location: target }), error => {
      assert.equal(error.code, 'HTTP_REDIRECT_POLICY');
      assert.doesNotMatch(error.message, /private|password|attacker|fixture/);
      return true;
    });
  }
  assert.throws(() => nextHttpRedirect({ url: 'https://evil.test/', status: 302, location: 'https://netflix.com/' }), { code: 'HTTP_REDIRECT_POLICY' });
});

test('five hops are allowed and a sixth redirect or malformed plan is rejected', () => {
  assert.equal(MAX_HTTP_REDIRECTS, 5);
  for (let redirects = 0; redirects < MAX_HTTP_REDIRECTS; redirects++) assert.ok(nextHttpRedirect({ url: originalUrl, status: 302, location: '/next', redirects }));
  assert.throws(() => nextHttpRedirect({ url: originalUrl, status: 302, location: '/next', redirects: 5 }), { code: 'HTTP_REDIRECT_LIMIT' });
  assert.throws(() => nextHttpRedirect({ url: originalUrl, status: 302, location: '/next', redirects: -1 }), { code: 'HTTP_REDIRECT_REQUEST' });
  assert.throws(() => nextHttpRedirect({ url: originalUrl, status: 302 }), { code: 'HTTP_REDIRECT_LOCATION' });
  assert.throws(() => nextHttpRedirect({ url: originalUrl, status: 302, location: '/next', method: 'GET\r\nX-Test' }), { code: 'HTTP_REDIRECT_REQUEST' });
});
