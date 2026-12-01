const { test } = require('node:test');
const assert = require('node:assert/strict');
const { collectGenerations } = require('./collect-generations.cjs');
const cases = [
  {
    id: 'one',
    question: '问题',
    source: '正文',
    expectedStatus: 'answered',
    requiredFacts: ['secret gold'],
  },
];

test('three repeats archive each result and never send review labels to generation', async () => {
  const report = { records: [] },
    saved = [];
  await collectGenerations(
    cases,
    async (input) => {
      assert.deepEqual(input, {
        id: 'one',
        question: '问题',
        source: '正文',
      });
      return { answer: '结果' };
    },
    async (name, row) => saved.push({ name, row }),
    report,
  );
  assert.deepEqual(
    saved.map((r) => r.name),
    ['r1-one.json', 'r2-one.json', 'r3-one.json'],
  );
  assert.deepEqual(
    saved.map((r) => r.row),
    report.records,
  );
  assert.equal(report.status, 'collected-requires-semantic-review');
});

test('quota failure is saved once and stops further requests without exposing provider text', async () => {
  let calls = 0;
  const report = { records: [] },
    saved = [];
  await collectGenerations(
    cases,
    async () => {
      calls++;
      throw { status: 402, message: 'private URL and credentials' };
    },
    async (_name, row) => saved.push(row),
    report,
  );
  assert.equal(calls, 1);
  assert.equal(saved.length, 1);
  assert.equal(report.status, 'blocked-model-service');
  assert.equal(saved[0].httpStatus, 402);
  assert.ok(!JSON.stringify(report).includes('private'));
});

test('retains the budget stop reason when production normalizes a transport error', async () => {
  const report = { records: [] },
    saved = [];
  let calls = 0;
  await collectGenerations(
    cases,
    async () => {
      calls++;
      throw { code: 'MODEL_UNAVAILABLE', message: 'private details' };
    },
    async (_name, row) => saved.push(row),
    report,
    { stopped: () => 'call-limit' },
  );
  assert.equal(calls, 1);
  assert.equal(report.status, 'stopped-evaluation-budget');
  assert.equal(saved[0].stopReason, 'call-limit');
  assert.ok(!JSON.stringify(saved).includes('private'));
});

test('a metered HTTP failure stays a blocked service after production error normalization', async () => {
  const report = { records: [] };
  let calls = 0;
  await collectGenerations(
    cases,
    async () => {
      calls++;
      throw { code: 'MODEL_PAYMENT_REQUIRED' };
    },
    async () => {},
    report,
    { stopped: () => 'model-http-error' },
  );
  assert.equal(calls, 1);
  assert.equal(report.status, 'blocked-model-service');
  assert.equal(report.records[0].blocked, true);
  assert.equal(report.records[0].stopReason, undefined);
});

test('transient failure remains recorded and archive failure aborts instead of losing later outputs', async () => {
  let calls = 0;
  const report = { records: [] };
  await collectGenerations(
    cases,
    async () => {
      if (++calls === 1) throw { status: 500 };
      return {};
    },
    async () => {},
    report,
  );
  assert.deepEqual(
    report.records.map((r) => r.status),
    ['error', 'ok', 'ok'],
  );
  calls = 0;
  await assert.rejects(
    collectGenerations(
      cases,
      async () => {
        calls++;
        return {};
      },
      async () => {
        throw Error('archive full');
      },
      { records: [] },
    ),
    /archive full/,
  );
  assert.equal(calls, 1);
});
