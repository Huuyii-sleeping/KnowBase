const { test } = require('node:test');
const assert = require('node:assert/strict');
const { providerRelay } = require('./provider-relay.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
test('provider boundary shares actual send budget across direct and proxy clients and prevents Pro', async () => {
  let calls = 0;
  const budget = requestBudget({
    model: 'deepseek-flash',
    maxCalls: 1,
    maxTokens: 10000,
  });
  const relay = await providerRelay({
    baseURL: 'http://unused.test',
    apiKey: 'supplier-secret',
    budget,
    output: '/dev/null',
    fetcher: async (url, init) => {
      calls++;
      assert.equal(init.headers.authorization, 'Bearer supplier-secret');
      return Response.json({
        model: 'deepseek-flash',
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    },
  });
  try {
    const body = {
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
      stream: false,
      max_tokens: 4096,
      messages: [],
    };
    const send = (b) =>
      fetch(relay.baseURL + '/chat/completions', {
        method: 'POST',
        body: JSON.stringify(b),
      });
    assert.equal((await send(body)).status, 200);
    assert.equal((await send(body)).status, 503);
    assert.equal(calls, 1);
    assert.equal(budget.snapshot().calls, 1);
    assert.equal(
      (await send({ ...body, model: 'deepseek-v4-pro' })).status,
      503,
    );
    assert.equal(calls, 1);
    assert.equal((await fetch(relay.baseURL + '/models')).status, 404);
  } finally {
    await relay.close();
  }
});
test('provider identity mismatch or unknown usage stops subsequent calls', async () => {
  for (const body of [
    {
      model: 'other-model',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    },
    { model: 'deepseek-flash' },
  ]) {
    const budget = requestBudget({
      model: 'deepseek-flash',
      maxCalls: 2,
      maxTokens: 10000,
    });
    const relay = await providerRelay({
      baseURL: 'http://unused.test',
      apiKey: 'secret',
      budget,
      output: '/dev/null',
      fetcher: async () => Response.json(body),
    });
    try {
      await fetch(relay.baseURL + '/chat/completions', {
        method: 'POST',
        body: JSON.stringify({
          model: 'deepseek-flash',
          thinking: { type: 'disabled' },
          stream: false,
          max_tokens: 4096,
          messages: [],
        }),
      });
      assert.ok(budget.snapshot().stopReason);
    } finally {
      await relay.close();
    }
  }
});
