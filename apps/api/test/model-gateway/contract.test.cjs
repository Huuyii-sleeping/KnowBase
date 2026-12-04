// Actual pinned LiteLLM process -> local fake upstream; no supplier calls.
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const { startGateway } = require('./environment.cjs');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { ConfigService } = apiRequire('@nestjs/config');
const { LiteLlmChatModelService } = load(
  'answer/litellm-chat-model.service.js',
);
const { runWithAnswerDeadline } = load('answer/answer-execution.js');
const { AnswerTelemetry, withAnswerTelemetry } = load(
  'observability/answer-telemetry.js',
);
let gateway,
  upstream,
  mode = 'success',
  calls = [],
  aborted = 0,
  model;
const output = `reports/modernization-m3/contract-${process.pid}`;
const completion = () => ({
  id: 'm3-fixture',
  object: 'chat.completion',
  created: 1,
  model: 'deepseek-flash',
  choices: [
    {
      index: 0,
      message: {
        role: 'assistant',
        content:
          '{"status":"answered","claims":[{"text":"须审批。","evidence":[{"sourceId":"S1","quote":"须审批。"}]}]}',
      },
      finish_reason: mode === 'length' ? 'length' : 'stop',
    },
  ],
  ...(mode === 'missing-usage'
    ? {}
    : {
        usage: {
          prompt_tokens: 12,
          completion_tokens: 8,
          total_tokens: 20,
          prompt_cache_hit_tokens: 7,
          prompt_cache_miss_tokens: 5,
        },
      }),
});
before(
  async () => {
    upstream = createServer(async (req, res) => {
      let body = '';
      for await (const p of req) body += p;
      calls.push({
        path: req.url,
        body: JSON.parse(body),
        key: req.headers.authorization,
      });
      if (mode === 'held') {
        res.on('close', () => {
          if (!res.writableFinished) aborted++;
        });
        return;
      }
      if (typeof mode === 'number') {
        res.writeHead(mode, {
          'content-type': 'application/json',
          'retry-after': '10',
        });
        res.end(
          JSON.stringify({
            error: { message: 'local-fixture-error', type: 'api_error' },
          }),
        );
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(mode === 'malformed' ? '{' : JSON.stringify(completion()));
    });
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    gateway = await startGateway({
      upstream: `http://127.0.0.1:${upstream.address().port}/v1`,
      output,
    });
    model = new LiteLlmChatModelService(
      new ConfigService({
        LITELLM_BASE_URL: gateway.origin + '/v1',
        LITELLM_API_KEY: gateway.key,
      }),
    );
  },
  { timeout: 120000 },
);
after(async () => {
  await gateway?.close();
  if (upstream)
    await new Promise((resolve) => {
      upstream.close(resolve);
      upstream.closeAllConnections();
    });
});
test('actual proxy preserves Flash request, quote contract, returned identity and cache usage', async () => {
  mode = 'success';
  calls = [];
  const events = [],
    telemetry = new AnswerTelemetry((e) => events.push(e));
  const result = await withAnswerTelemetry(telemetry, () =>
    model.generate('须审批。'),
  );
  telemetry.finish({ status: 'success' });
  assert.equal(JSON.parse(result).claims[0].evidence[0].quote, '须审批。');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/v1/chat/completions');
  assert.equal(calls[0].key, 'Bearer m3-test-upstream-relay');
  assert.deepEqual(calls[0].body.thinking, { type: 'disabled' });
  for (const [k, v] of Object.entries({
    model: 'deepseek-flash',
    stream: false,
    temperature: 0,
    max_tokens: 4096,
  }))
    assert.equal(calls[0].body[k], v);
  const event = events.find((e) => e.event === 'rag.answer.model');
  assert.equal(event.returnedModel, 'deepseek-flash');
  assert.equal(event.cacheReadTokens, 7);
  assert.equal(event.usage.totalTokens, 20);
});
for (const [status, code] of [
  [401, 'MODEL_CONFIGURATION_ERROR'],
  [402, 'MODEL_PAYMENT_REQUIRED'],
  [429, 'MODEL_RATE_LIMITED'],
  [500, 'MODEL_UNAVAILABLE'],
  [503, 'MODEL_UNAVAILABLE'],
  [504, 'MODEL_TIMEOUT'],
])
  test(`actual proxy preserves HTTP ${status} and adds no hidden retries`, async () => {
    mode = status;
    calls = [];
    await assert.rejects(model.generate('error fixture'), { code });
    assert.equal(calls.length, 1);
  });
test('truncation never becomes a successful answer', async () => {
  mode = 'length';
  await assert.rejects(model.generate('x'), { code: 'MODEL_OUTPUT_LIMIT' });
});
test('malformed provider responses never become answer text', async () => {
  mode = 'malformed';
  calls = [];
  await assert.rejects(model.generate('malformed fixture'));
  assert.ok(calls.length <= 2);
});
test('missing usage is not silently presented as measured zero', async () => {
  mode = 'missing-usage';
  const events = [],
    telemetry = new AnswerTelemetry((e) => events.push(e));
  try {
    await withAnswerTelemetry(telemetry, () => model.generate('usage fixture'));
  } finally {
    telemetry.finish({ status: 'success' });
  }
  const event = events.find((e) => e.event === 'rag.answer.model');
  assert.equal(event.usage.totalTokens, null);
});
test('unknown model and invalid gateway key never reach supplier', async () => {
  mode = 'success';
  calls = [];
  for (const [key, name] of [
    [gateway.key, 'deepseek-v4-pro'],
    ['wrong-key', 'deepseek-flash'],
  ]) {
    const response = await fetch(gateway.origin + '/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: name,
        messages: [{ role: 'user', content: 'x' }],
        stream: false,
      }),
    });
    assert.ok(!response.ok);
  }
  assert.equal(calls.length, 0);
});
test('caller disconnect cancels the held upstream request', async () => {
  mode = 'held';
  calls = [];
  aborted = 0;
  const controller = new AbortController();
  const work = runWithAnswerDeadline(
    () => model.generate('cancel fixture'),
    controller.signal,
  );
  const checked = assert.rejects(work, { code: 'ANSWER_CANCELLED' });
  for (let i = 0; i < 200 && calls.length === 0; i++) await delay(10);
  assert.equal(calls.length, 1);
  controller.abort();
  await checked;
  for (let i = 0; i < 200 && !aborted; i++) await delay(10);
  assert.equal(aborted, 1);
});
