const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startGateway } = require('./environment.cjs');
test('gateway startup requires a pinned runtime rather than silently using a system Python', async () => {
  await assert.rejects(
    startGateway({
      python: '',
      upstream: 'http://localhost',
      output: '/must-not-exist',
    }),
    /pinned Python runtime/,
  );
  await assert.rejects(
    startGateway({
      python: '/does-not-exist/python',
      upstream: 'http://localhost',
      output: '/must-not-exist',
    }),
  );
});
