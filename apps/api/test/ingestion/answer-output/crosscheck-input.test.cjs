const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { frozenCases } = require('./crosscheck-input.cjs');
const { digest } = require('../protocol/validate.cjs');
const { root } = require('../assessment/dataset.cjs');

test('both frozen suites load with explicit explanation and non-invention counterexamples', async () => {
  const legacy = await frozenCases(
    path.join(root, 'benchmarks/answer-output-repairs-v1'),
  );
  const current = await frozenCases(
    path.join(root, 'benchmarks/answer-explanations-v1'),
  );
  assert.equal(legacy.cases.length, 6);
  assert.equal(current.cases.length, 12);
  for (const id of [
    'unknown-reason',
    'prohibition-no-reason',
    'brief-request',
    'positive-reason',
    'cumulative-conditions',
  ])
    assert.ok(current.cases.some((c) => c.id === id));
});

test('changed bytes and invalid frozen cases fail before any model call or archive', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'answer-input-'));
  const good = {
    id: 'case-one',
    question: '允许吗？',
    source: '禁止。',
    expectedStatus: 'answered',
    requiredFacts: ['禁止'],
    forbiddenFacts: [],
  };
  async function save(cases, sha) {
    const bytes = JSON.stringify({
      schema: 'answer-completeness-crosscheck-v1',
      cases,
    });
    await writeFile(path.join(directory, 'cases.json'), bytes);
    await writeFile(
      path.join(directory, 'freeze.json'),
      JSON.stringify({ casesSha256: sha || digest(bytes) }),
    );
  }
  try {
    await save([good], 'incorrect');
    await assert.rejects(frozenCases(directory), /changed after freeze/);
    for (const cases of [
      [],
      [good, good],
      [{ ...good, id: '../escape' }],
      [{ ...good, source: '' }],
      [{ ...good, expectedStatus: 'ok' }],
      [{ ...good, requiredFacts: null }],
    ]) {
      await save(cases);
      await assert.rejects(frozenCases(directory));
    }
    await save([good]);
    assert.equal(
      (await frozenCases(directory)).cases[0].source,
      good.source,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
