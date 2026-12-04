const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fullchainTransport } = require('./fullchain-transport.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
test('BGE tracing preserves scores and rethrows sanitized failure diagnostics', async () => {
  const { traceBgeScore } = require('./fullchain-bge.cjs');
  const trace = {};
  const scores = new Map([['chunk', 1]]);
  assert.equal(await traceBgeScore(async () => scores, [], trace), scores);
  assert.deepEqual(trace.bge.scores, [['chunk', 1]]);
  const failure = Object.assign(new Error('private provider body'), {
    reason: 'runtime_busy',
  });
  await assert.rejects(
    traceBgeScore(
      async () => {
        throw failure;
      },
      [],
      trace,
    ),
    (error) => error === failure,
  );
  assert.equal(trace.bgeFailure.reason, 'runtime_busy');
  assert.ok(!JSON.stringify(trace).includes('private provider body'));
});

test('acceptance plan rejects wrong model, profile and budgets before loading data', async () => {
  const { inputPlan } = require('./fullchain-plan.cjs');
  const valid = {
    model: 'deepseek-flash',
    profile: 'acceptance',
    maxCalls: 384,
    maxTokens: 1800000,
  };
  for (const change of [
    { model: 'deepseek-v4-pro' },
    { profile: 'development' },
    { maxCalls: 0 },
    { maxTokens: NaN },
  ]) {
    await assert.rejects(
      inputPlan({ ...valid, ...change, vectors: '/does-not-exist' }),
      (error) => error.code !== 'ENOENT',
    );
  }
});
test('fullchain sends only Flash through shared hard budget; local HTTP and BGE do not count', async () => {
  const meter = requestBudget({
      model: 'deepseek-flash',
      maxCalls: 1,
      maxTokens: 10000,
    }),
    requests = [];
  const transport = fullchainTransport({
    baseURL: 'http://model.test/v1',
    bgeOrigin: 'http://bge.test',
    localOrigin: 'http://local.test',
    budget: meter,
    output: '/dev/null',
    fetcher: async (url) => {
      requests.push(String(url));
      return Response.json({
        model: 'deepseek-flash',
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    },
  });
  await transport('http://local.test/api/v1/rag/answer', {});
  await transport('http://bge.test/rerank', {});
  assert.equal(meter.snapshot().calls, 0);
  const init = {
    body: JSON.stringify({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
      stream: false,
      messages: [],
      max_tokens: 4096,
    }),
  };
  await transport('http://model.test/v1/chat/completions', init);
  await assert.rejects(
    transport('http://model.test/v1/chat/completions', init),
    (e) => e.reason === 'call-limit',
  );
  await assert.rejects(
    transport('http://other.test', {}),
    (e) => e.reason === 'unexpected-fullchain-endpoint',
  );
  assert.equal(requests.length, 3);
  assert.equal(meter.snapshot().observedTokens, 12);
});
test('non-Flash requests stop before any provider send, including attempted recovery', async () => {
  const meter = requestBudget({
    model: 'deepseek-flash',
    maxCalls: 3,
    maxTokens: 10000,
  });
  let calls = 0;
  const transport = fullchainTransport({
    baseURL: 'http://model.test',
    bgeOrigin: 'http://bge.test',
    localOrigin: 'http://local.test',
    budget: meter,
    output: '/dev/null',
    fetcher: async () => {
      calls++;
    },
  });
  await assert.rejects(
    transport('http://model.test/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4-pro' }),
    }),
  );
  assert.equal(calls, 0);
  assert.equal(meter.snapshot().stopReason, 'request-policy-mismatch');
});

test('metrics distinguish membership, all facts and incomplete pairs from semantic correctness', () => {
  const { recordMetrics, pairedMetrics } = require('./fullchain-metrics.cjs');
  const doc = {
    id: 'gold',
    documentId: 'doc',
    generation: 'gen',
    contentId: 'body',
  };
  const item = {
    id: 'case',
    status: 'answered',
    facts: ['22分钟', '7分钟'],
    evidence: [{ document: 'gold', quote: '22分钟' }],
  };
  const hit = { documentId: 'doc', chunkId: 'chunk', content: '22分钟' };
  const record = {
    round: 1,
    backend: 'milvus',
    queryId: 'case',
    httpStatus: 201,
    response: {
      status: 'answered',
      answer: '22分钟',
      citations: [
        {
          documentId: 'doc',
          chunkId: 'chunk',
          sourceId: 'S1',
          quotes: ['22分钟'],
          sourceReference: { version: 1, contentId: 'body', generation: 'gen' },
        },
      ],
    },
    trace: {
      bge: {},
      bgeSelected: true,
      merged: [hit],
      reranked: [hit],
      context: { items: [hit] },
      generation: { attempts: [{}], outcome: 'answered' },
    },
  };
  const result = recordMetrics(record, item, [doc]);
  assert.equal(result.citationMembership, true);
  assert.equal(result.allLiteralFacts, false);
  assert.equal(result.semanticVerdict, 'pending-human-review');
  assert.deepEqual(result.contextEvidence, [true]);
  assert.equal(pairedMetrics([record], [item], [doc]).pairs.length, 0);
  const citation = record.response.citations[0];
  citation.sourceId = undefined;
  assert.equal(recordMetrics(record, item, [doc]).citationMembership, false);
  citation.sourceId = 'S1';
  record.response.citations[0].sourceReference.generation = 'old';
  assert.equal(recordMetrics(record, item, [doc]).citationMembership, false);
});
