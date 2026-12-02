'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { gzipSync } = require('node:zlib');
const { nextHttpRedirect } = require('../src/core/http-redirect.cjs');
const { decodeHttpContent } = require('../src/core/http-content.cjs');

const hostSource = fs.readFileSync(path.join(__dirname, '../src/runtime/host.cjs'), 'utf8');
const headersStart = hostSource.indexOf('function reqHeaders(');
const headersEnd = hostSource.indexOf('\nfunction parseJsonStream(', headersStart);
const loadStart = hostSource.indexOf('function httpLoad(');
const loadEnd = hostSource.indexOf('\nconst missing = new Map();', loadStart);
assert.ok(headersStart >= 0 && headersEnd > headersStart && loadStart > headersEnd && loadEnd > loadStart, 'actual host function boundaries must remain explicit');
const actualFunctions = hostSource.slice(headersStart, headersEnd) + '\n' + hostSource.slice(loadStart, loadEnd);

function fixture(t, plans, cookies = {}) {
  const calls = [], timers = new Set(), requestTimers = new Set(), jar = new Map(Object.entries(cookies));
  const uiContext = vm.createContext({});
  const later = (set, callback, delay = 0) => { const timer = setTimeout(() => { set.delete(timer); callback(); }, delay); set.add(timer); return timer; };
  const clear = timer => { clearTimeout(timer); timers.delete(timer); requestTimers.delete(timer); };
  const transport = {
    request(options, onResponse) {
      const request = new EventEmitter(), writes = [], index = calls.length, plan = plans[index];
      assert.ok(plan, 'unexpected extra HTTP request');
      const record = { options: { ...options, headers: { ...options.headers } }, writes, request };
      calls.push(record); request.destroyed = false;
      request.write = data => { writes.push(Buffer.from(data)); return true; };
      request.destroy = error => {
        if (request.destroyed) return request;
        request.destroyed = true;
        if (error) later(requestTimers, () => request.emit('error', error));
        later(requestTimers, () => request.emit('close'));
        return request;
      };
      request.end = () => {
        if (plan.hangBeforeHeaders) return;
        later(requestTimers, () => {
          if (request.destroyed) return;
          const response = new EventEmitter(); response.statusCode = plan.status || 200;
          response.headers = Object.fromEntries(Object.entries(plan.headers || {}).map(([key, value]) => [key.toLowerCase(), value]));
          if (plan.location !== undefined) response.headers.location = plan.location;
          response.rawHeaders = Object.entries(response.headers).flatMap(([key, value]) => Array.isArray(value) ? value.flatMap(item => [key, String(item)]) : [key, String(value)]);
          response.resume = () => { record.resumed = true; return response; };
          response.destroy = () => { record.responseDestroyed = true; };
          record.response = response;
          onResponse(response);
          if (plan.hangBody) return;
          later(requestTimers, () => {
            if (request.destroyed || record.responseDestroyed) return;
            if (plan.body !== undefined) response.emit('data', Buffer.from(plan.body));
            response.emit('end');
          }, plan.bodyDelay || 0);
        }, plan.headerDelay || 0);
      };
      return request;
    },
  };
  const sandbox = {
    NREQ: 0, NETLOG: false, URL, Buffer, Uint8Array, require, vm, context: uiContext,
    process: { env: { REAL_UIBOOT: '1' } }, console: { log() {} },
    https: transport, http: transport, jar,
    jarHeader: () => [...jar].map(([key, value]) => key + '=' + value).join('; '),
    jarSet(value) { const pair = String(value).split(';')[0], separator = pair.indexOf('='); if (separator > 0) jar.set(pair.slice(0, separator), pair.slice(separator + 1)); },
    decodeHttpContent, nextHttpRedirect,
    safeRuntimeStatus() {}, rememberUiPolicy() {}, recordRuntimeException() {},
    parseJsonStream() { throw new Error('this fixture does not request jsonstream'); },
    setImmediate,
    setTimeout: (callback, delay) => later(timers, callback, delay), clearTimeout: clear,
  };
  vm.runInNewContext(actualFunctions + '\nglobalThis.actualHttpLoad = httpLoad;', sandbox, { filename: 'actual-host-httpLoad.fixture.js' });
  t.after(() => { for (const timer of [...timers, ...requestTimers]) clear(timer); for (const call of calls) call.request.destroyed = true; });
  const result = options => new Promise((resolve, reject) => {
    const guard = setTimeout(() => reject(new Error('HTTP fixture exceeded its bounded test deadline')), 1000);
    sandbox.actualHttpLoad(options, value => { clearTimeout(guard); resolve(value); });
  });
  return { calls, timers, jar, uiContext, load: sandbox.actualHttpLoad, result };
}
const cookie = headers => Object.entries(headers).find(([key]) => key.toLowerCase() === 'cookie')?.[1];
const entityHeaders = headers => Object.keys(headers).filter(key => /^(?:content-length|content-type|content-encoding|transfer-encoding)$/i.test(key));

test('actual httpLoad follows 302 to final decoded policy and preserves original/final URL', async t => {
  const original = 'https://uiboot.netflix.com/apps/gibbontvui/upgrade_policy';
  const app = fixture(t, [{ status: 302, location: '/appboot/selected', headers: { 'set-cookie': 'fixture_session=renewed; Path=/' } }, { headers: { 'content-encoding': 'gzip' }, body: gzipSync('{"ui":{"version":"fixture"}}') }], { NetflixId: 'fixture' });
  const response = await app.result({ url: original });
  assert.equal(app.calls.length, 2); assert.equal(app.calls[1].options.path, '/appboot/selected');
  assert.equal(response.statusCode, 200); assert.equal(response.url, original); assert.equal(response.finalURL, 'https://uiboot.netflix.com/appboot/selected');
  assert.equal(response.data, '{"ui":{"version":"fixture"}}'); assert.match(cookie(app.calls[1].options.headers), /fixture_session=renewed/);
  assert.ok(app.calls.every(call => call.options.rejectUnauthorized === true)); assert.equal(app.timers.size, 0);
});

test('actual redirect transport removes cross-origin credentials without copying them to CDN requests', async t => {
  const app = fixture(t, [{ status: 302, location: 'https://assets.nflxext.com/next.js' }, { body: 'ok' }], { NetflixId: 'fixture' });
  const response = await app.result({ url: 'https://uiboot.netflix.com/first', headers: { Authorization: 'fixture-authorization', Cookie: 'fixture-explicit-cookie', 'Proxy-Authorization': 'fixture-proxy', 'X-Fixture': 'preserved' } });
  assert.equal(response.statusCode, 200); assert.equal(app.calls[1].options.hostname, 'assets.nflxext.com');
  assert.equal(cookie(app.calls[1].options.headers), undefined);
  assert.equal(Object.keys(app.calls[1].options.headers).some(key => /authorization/i.test(key)), false);
  assert.equal(app.calls[1].options.headers['X-Fixture'], 'preserved');
});

test('actual 301/302/303 POST redirects send GET with no payload or entity headers', async t => {
  for (const status of [301, 302, 303]) for (const bodyField of ['data', 'body', 'post']) {
    const app = fixture(t, [{ status, location: '/final' }, { body: 'ok' }]);
    const response = await app.result({ url: 'https://uiboot.netflix.com/start', method: 'POST', [bodyField]: 'fixture-body', headers: { 'Content-Type': 'application/json', 'content-length': '12', 'Content-Encoding': 'identity' } });
    assert.equal(response.statusCode, 200); assert.equal(app.calls[0].options.method, 'POST'); assert.equal(Buffer.concat(app.calls[0].writes).toString(), 'fixture-body');
    assert.equal(app.calls[1].options.method, 'GET'); assert.equal(app.calls[1].writes.length, 0); assert.deepEqual(entityHeaders(app.calls[1].options.headers), []);
  }
});

test('actual 307/308 redirects preserve binary body and method through every hop', async t => {
  const payload = Buffer.from([0, 1, 200, 255]);
  const app = fixture(t, [{ status: 307, location: '/second' }, { status: 308, location: '/final' }, { body: 'done' }]);
  const response = await app.result({ url: 'https://uiboot.netflix.com/start', method: 'POST', data: payload, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(response.statusCode, 200); assert.equal(response.finalURL, 'https://uiboot.netflix.com/final');
  for (const call of app.calls) { assert.equal(call.options.method, 'POST'); assert.deepEqual(Buffer.concat(call.writes), payload); assert.equal(Number(call.options.headers['Content-Length']), payload.length); }
});

test('actual 301 PUT and 303 HEAD retain their required methods', async t => {
  for (const [status, method] of [[301, 'PUT'], [303, 'HEAD']]) {
    const app = fixture(t, [{ status, location: '/final' }, { body: '' }]);
    assert.equal((await app.result({ url: 'https://uiboot.netflix.com/start', method })).statusCode, 200);
    assert.equal(app.calls[1].options.method, method);
  }
});

test('native requestMethod aliases select POST and HEAD without a method override', async t => {
  for (const requestMethod of ['POST', 'HEAD']) {
    const app = fixture(t, [{ status: 303, location: '/final' }, { body: '' }]);
    const response = await app.result({ url: 'https://uiboot.netflix.com/start', requestMethod });
    assert.equal(response.statusCode, 200); assert.equal(app.calls[0].options.method, requestMethod);
    assert.equal(app.calls[1].options.method, requestMethod === 'POST' ? 'GET' : 'HEAD');
    assert.equal(app.calls[1].writes.length, 0);
  }
});

test('native arraybuffer and uint8array responses belong to the active UI VM and preserve exact bytes', async t => {
  const payload = Buffer.from([0, 1, 200, 255]);
  for (const format of ['arraybuffer', 'uint8array']) {
    const app = fixture(t, [{ status: 302, location: '/final' }, { body: payload }]);
    const response = await app.result({ url: 'https://uiboot.netflix.com/start', format });
    const NativeType = vm.runInContext(format === 'arraybuffer' ? 'ArrayBuffer' : 'Uint8Array', app.uiContext);
    assert.equal(response.data instanceof NativeType, true);
    assert.deepEqual(Buffer.from(format === 'arraybuffer' ? new Uint8Array(response.data) : response.data), payload);
    assert.equal(response.data.byteLength, payload.length);
  }
});

test('actual redirect chain shares its original total deadline', async t => {
  const app = fixture(t, [{ status: 302, location: '/final', headerDelay: 20 }, { hangBeforeHeaders: true }]);
  const started = Date.now(), response = await app.result({ url: 'https://uiboot.netflix.com/start', timeout: { overall: 80 } });
  assert.equal(response.statusCode, 999); assert.equal(response.errorgroup, 1); assert.equal(app.calls.length, 2);
  assert.ok(app.calls[1].options.timeout < app.calls[0].options.timeout - 5);
  assert.ok(Date.now() - started < 250); assert.equal(app.calls[1].request.destroyed, true); assert.equal(app.timers.size, 0);
});

test('native numeric timeout bounds the entire redirect chain', async t => {
  const app = fixture(t, [{ status: 302, location: '/final', headerDelay: 20 }, { hangBeforeHeaders: true }]);
  const started = Date.now(), response = await app.result({ url: 'https://uiboot.netflix.com/start', requestMethod: 'HEAD', timeout: 80 });
  assert.equal(response.statusCode, 999); assert.equal(response.errorgroup, 1); assert.equal(app.calls.length, 2);
  assert.ok(app.calls[0].options.timeout <= 80); assert.ok(app.calls[1].options.timeout < app.calls[0].options.timeout - 5);
  assert.ok(Date.now() - started < 250); assert.equal(app.timers.size, 0);
});

test('parent cancel aborts the active redirected request and clears its deadline without late callback', async t => {
  const app = fixture(t, [{ status: 302, location: '/final' }, { hangBeforeHeaders: true }]);
  let callbacks = 0;
  const handle = app.load({ url: 'https://uiboot.netflix.com/start', timeout: { overall: 100 } }, () => callbacks++);
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(app.calls.length, 2);
  handle.cancel(); assert.equal(app.calls[1].request.destroyed, true); assert.equal(app.timers.size, 0);
  await new Promise(resolve => setTimeout(resolve, 120)); assert.equal(callbacks, 0);
});

test('actual redirect errors and excessive hops fail once without contacting an unapproved target', async t => {
  for (const location of ['https://unapproved.example/next', 'http://uiboot.netflix.com/next', 'https://fixture:password@uiboot.netflix.com/next', undefined]) {
    const app = fixture(t, [{ status: 302, location }]);
    assert.equal((await app.result({ url: 'https://uiboot.netflix.com/start' })).statusCode, 999); assert.equal(app.calls.length, 1);
  }
  const app = fixture(t, Array.from({ length: 6 }, (_, index) => ({ status: 302, location: '/hop' + index })));
  const response = await app.result({ url: 'https://uiboot.netflix.com/start' }); assert.equal(response.statusCode, 999); assert.equal(app.calls.length, 6);
});
