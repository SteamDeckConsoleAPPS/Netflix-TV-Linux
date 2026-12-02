'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { STREAMING_POOL_BYTES, createMediaBufferBudget } = require('../src/core/media-budget.cjs');

test('a shared 64 MiB streaming budget supports divided and unified native requests consistently', () => {
  const budget = createMediaBufferBudget();
  let status = budget.status();
  assert.equal(status.video.limitSize + status.audio.limitSize, STREAMING_POOL_BYTES);
  assert.equal(budget.set(60 * 1048576, 4 * 1048576).success, true);
  status = budget.status(); assert.equal(status.video.limitSize, 60 * 1048576); assert.equal(status.audio.limitSize, 4 * 1048576);
  assert.equal(budget.set(STREAMING_POOL_BYTES, STREAMING_POOL_BYTES).success, true);
  assert.equal(budget.status().video.limitSize, STREAMING_POOL_BYTES);
  assert.equal(budget.status().audio.limitSize, STREAMING_POOL_BYTES);
});

test('invalid reservations cannot enlarge the configured budget or mutate its state', () => {
  const budget = createMediaBufferBudget(), before = budget.status();
  for (const pair of [[0, 1], [-1, 1], [1, NaN], [1, '8'], [STREAMING_POOL_BYTES, 1], [STREAMING_POOL_BYTES + 1, 1]]) assert.equal(budget.set(...pair).success, false);
  assert.deepEqual(budget.status(), before);
  const snapshot = budget.status(); snapshot.video.limitSize = 1;
  assert.deepEqual(budget.status(), before);
});

