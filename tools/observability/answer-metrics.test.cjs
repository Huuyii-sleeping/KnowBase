const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const {
  parseLogLine,
  AnswerMetrics,
  distribution,
} = require('./answer-metrics.cjs');
const usage = {
  reportedInputTokens: 12,
  reportedOutputTokens: 8,
  reportedTotalTokens: 20,
  completeCalls: 1,
  unknownCalls: 0,
};
function terminal(requestId, extra = {}) {
  return {
    schemaVersion: 1,
    event: 'rag.answer.completed',
    requestId,
    status: 'success',
    latencyMs: 10,
    stages: {
      'rerank.total': { count: 1, latencyMs: 4, failures: 0, interrupted: 0 },
    },
    reranks: [{ path: 'bge', reason: 'model_selected' }],
    modelCalls: 1,
    transportRetries: 0,
    citationRepairs: 0,
    usage: { ...usage },
    ...extra,
  };
}

test('parses JSON and prefixed ANSI Nest logs; unrelated lines do not leak into output', () => {
  const event = terminal('a');
  assert.deepEqual(
    parseLogLine('\x1b[32m[Nest] LOG ' + JSON.stringify(event)),
    event,
  );
  assert.equal(parseLogLine('private debug line'), null);
  assert.equal(parseLogLine('{invalid'), null);
  assert.deepEqual(distribution([]), { count: 0, p50Ms: null, p95Ms: null });
  assert.deepEqual(distribution([100, 1, 2, 3]), {
    count: 4,
    p50Ms: 2,
    p95Ms: 100,
  });
});

test('counts service outcomes separately from quality; includes failures, unknown usage and real fallback denominator', () => {
  const metrics = new AnswerMetrics();
  for (const id of ['a', 'b', 'c', 'd', 'e'])
    metrics.add({
      schemaVersion: 1,
      requestId: id,
      event: 'rag.answer.started',
    });
  metrics.add(terminal('a'));
  metrics.add(
    terminal('b', {
      status: 'refusal',
      outcome: 'invalid-evidence',
      latencyMs: 20,
      reranks: [{ path: 'rule', reason: 'api_busy' }],
    }),
  );
  metrics.add(
    terminal('c', {
      event: 'rag.answer.failed',
      status: 'error',
      errorCode: 'MODEL_TIMEOUT',
      latencyMs: 30000,
      reranks: [{ path: 'rule', reason: 'configured_rule' }],
      usage: {
        ...usage,
        completeCalls: 0,
        unknownCalls: 1,
        reportedInputTokens: 0,
        reportedOutputTokens: 0,
        reportedTotalTokens: 0,
      },
    }),
  );
  metrics.add(
    terminal('d', {
      reranks: [{ path: 'rule', reason: 'empty_pool' }],
      modelCalls: 0,
      usage: { ...usage, completeCalls: 0 },
    }),
  );
  const result = metrics.result();
  assert.equal(result.completedRequests, 4);
  assert.equal(result.incompleteRequests, 1);
  assert.equal(result.answered, 2);
  assert.equal(result.refusals, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.serviceSuccessRate, 0.75);
  assert.equal(result.outcomes['invalid-evidence'], 1);
  assert.equal(result.rerank.fallbackRate, 0.5);
  assert.equal(result.usage.unknownCalls, 1);
  assert.equal(result.latency.p95Ms, 30000);
  assert.deepEqual(result.errors, { MODEL_TIMEOUT: 1 });
  assert.equal(result.stages['rerank.total'].count, 4);
});

test('rejects malformed terminal records, reports incomplete logs and deduplicates overlapping files', () => {
  const metrics = new AnswerMetrics();
  metrics.add(terminal('a'));
  metrics.add(terminal('a'));
  for (const extra of [
    { schemaVersion: 2 },
    { latencyMs: -1 },
    { stages: { bad: null } },
    { usage: {} },
    { status: 'anything' },
    { reranks: [{}] },
    { modelCalls: 1.5 },
  ])
    metrics.add(terminal('bad', extra));
  const result = metrics.result();
  assert.equal(result.completedRequests, 1);
  assert.equal(result.duplicateTerminals, 1);
  assert.equal(result.invalidEvents, 7);
  assert.equal(result.terminalsWithoutStart, 1);
  assert.equal(new AnswerMetrics().result().serviceSuccessRate, null);
});

test('reports protected RRF fallback separately without reinterpreting legacy rule logs', () => {
  const metrics = new AnswerMetrics();
  metrics.add(
    terminal('legacy', { reranks: [{ path: 'rule', reason: 'api_busy' }] }),
  );
  metrics.add(
    terminal('protected', {
      reranks: [
        { path: 'rule', reason: 'api_busy', strategy: 'rule_anchors_rrf' },
      ],
    }),
  );
  metrics.add(
    terminal('bad', {
      reranks: [{ path: 'rule', reason: 'api_busy', strategy: 'unrecognized' }],
    }),
  );
  const { rerank, invalidEvents } = metrics.result();
  metrics.add(
    terminal('bad-bge', {
      reranks: [
        { path: 'bge', reason: 'model_selected', strategy: 'rule_anchors_rrf' },
      ],
    }),
  );
  assert.equal(rerank.rule, 2);
  assert.equal(rerank.rrfFallback, 1);
  assert.equal(rerank.fallbackRate, 1);
  assert.equal(invalidEvents, 1);
  assert.equal(metrics.result().invalidEvents, 2);
});

test('CLI consumes stdin, prints only aggregate fields and returns nonzero for bad paths or arguments', () => {
  const cli = path.join(__dirname, 'summarize-answers.cjs');
  const processResult = spawnSync(process.execPath, [cli], {
    input: 'secret-key debug\n' + JSON.stringify(terminal('a')) + '\n',
    encoding: 'utf8',
  });
  assert.equal(processResult.status, 0);
  assert.equal(JSON.parse(processResult.stdout).completedRequests, 1);
  assert.ok(!processResult.stdout.includes('secret-key'));
  for (const args of [['--bad'], [path.join(__dirname, 'missing-file')]]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /summary failed/);
  }
});

test('separates BM25 and RRF fallback markers, including failed terminals', () => {
  const metrics = new AnswerMetrics();
  metrics.add(
    terminal('bm25', {
      reranks: [
        { path: 'rule', reason: 'api_busy', strategy: 'rule_anchors_bm25' },
      ],
    }),
  );
  metrics.add(
    terminal('rrf', {
      reranks: [
        { path: 'rule', reason: 'cooldown', strategy: 'rule_anchors_rrf' },
      ],
    }),
  );
  metrics.add(
    terminal('failed', {
      event: 'rag.answer.failed',
      status: 'error',
      reranks: [
        { path: 'rule', reason: 'timeout', strategy: 'rule_anchors_bm25' },
      ],
    }),
  );
  metrics.add(
    terminal('bad', {
      reranks: [
        {
          path: 'bge',
          reason: 'model_selected',
          strategy: 'rule_anchors_bm25',
        },
      ],
    }),
  );
  const result = metrics.result();
  assert.equal(result.rerank.bm25Fallback, 2);
  assert.equal(result.rerank.rrfFallback, 1);
  assert.equal(result.rerank.rule, 3);
  assert.equal(result.rerank.fallbackRate, 1);
  assert.equal(result.invalidEvents, 1);
  assert.equal(result.failed, 1);
});
