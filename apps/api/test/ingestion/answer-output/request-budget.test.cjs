const { test } = require('node:test');
const assert = require('node:assert/strict');
const { requestBudget } = require('./request-budget.cjs');
const request = {
  model: 'flash',
  thinking: { type: 'disabled' },
  stream: false,
  messages: [{ role: 'user', content: '测试' }],
  max_tokens: 4096,
};
const usage = {
  prompt_tokens: 10,
  completion_tokens: 5,
  total_tokens: 15,
  prompt_cache_hit_tokens: 6,
};
const meter = (options = {}) =>
  requestBudget({
    model: 'flash',
    maxCalls: 2,
    maxTokens: 10000,
    ...options,
  });

test('reserves before send, counts repair calls, and replaces reservations with measured usage', () => {
  const budget = meter();
  const ticket = budget.reserve(request);
  assert.equal(budget.snapshot().calls, 1);
  assert.ok(budget.snapshot().accountedTokens >= 4096);
  ticket.settle(usage);
  assert.equal(budget.snapshot().accountedTokens, 15);
  assert.equal(budget.snapshot().observedTokens, 15);
  assert.equal(budget.snapshot().cacheHitTokens, 6);
  assert.equal(budget.snapshot().cacheMissTokens, 4);
  budget.reserve(request).settle(usage);
  assert.throws(
    () => budget.reserve(request),
    (e) => e.reason === 'call-limit',
  );
  assert.equal(budget.snapshot().calls, 2);
  assert.throws(() => ticket.settle(usage), /already settled/);
});

test('request reservations fit the remaining token budget before any transport', () => {
  const budget = meter({ maxTokens: 4300 });
  assert.throws(
    () => budget.reserve(request),
    (e) => e.reason === 'token-reservation-limit',
  );
  assert.equal(budget.snapshot().calls, 0);
  const parallel = meter({ maxTokens: 5000 });
  parallel.reserve(request);
  assert.throws(() => parallel.reserve(request));
  assert.equal(parallel.snapshot().calls, 1);
});

test('mismatched model, thinking or unbounded output cannot bypass the budget', () => {
  for (const body of [
    { ...request, model: 'pro' },
    { ...request, thinking: true },
    { ...request, stream: true },
    { ...request, messages: null },
    { ...request, max_tokens: null },
  ]) {
    const budget = meter();
    assert.throws(
      () => budget.reserve(body),
      (e) => e.code === 'EVALUATION_STOPPED',
    );
    assert.equal(budget.snapshot().calls, 0);
  }
  for (const maxCalls of [0, NaN, 1.5])
    assert.throws(() => meter({ maxCalls }));
});

test('unknown usage and failed responses retain reserved cost and stop instead of counting zero', () => {
  for (const bad of [
    null,
    {},
    { ...usage, total_tokens: 3 },
    { ...usage, total_tokens: '15' },
  ]) {
    const budget = meter();
    budget.reserve(request).settle(bad);
    assert.equal(budget.snapshot().unknownUsageCalls, 1);
    assert.ok(budget.snapshot().accountedTokens > 4096);
    assert.throws(
      () => budget.reserve(request),
      (e) => e.reason === 'unmeasured-usage',
    );
  }
  const failed = meter();
  failed.reserve(request).settle(null, 'model-http-error');
  assert.throws(() => failed.reserve(request));
  const exceeded = meter();
  exceeded.reserve(request).settle({
    prompt_tokens: 10000,
    completion_tokens: 1,
    total_tokens: 10001,
  });
  assert.equal(exceeded.snapshot().stopReason, 'token-limit');
});
