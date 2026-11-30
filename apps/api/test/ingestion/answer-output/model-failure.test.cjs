const { test } = require('node:test');
const assert = require('node:assert/strict');
const { modelFailure } = require('./model-failure.cjs');

test('quota and authentication failures stop evaluation without serially repeating requests', () => {
  for (const status of [401, 402, 403, 429])
    assert.deepEqual(modelFailure({ status }), {
      error: 'model-or-generation-failed',
      httpStatus: status,
      blocked: true,
    });
  assert.equal(modelFailure({ status: 500 }).blocked, false);
});

test('unknown and transport errors retain no provider message, endpoint or credentials', () => {
  for (const error of [
    undefined,
    { status: '402' },
    { status: 200 },
    { status: 600 },
    { message: 'private endpoint and credential', apiKey: 'secret' },
  ])
    assert.deepEqual(modelFailure(error), {
      error: 'model-or-generation-failed',
      blocked: false,
    });
});
