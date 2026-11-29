const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { root } = require('../assessment/dataset.cjs');
const { digest } = require('../protocol/validate.cjs');
const { load } = require('../runtime.cjs');
test('new synthetic crosscheck bytes are frozen before completeness changes with explicit unknowns', async () => {
  const directory = path.join(root, 'benchmarks/answer-output-repairs-v1');
  const bytes = await readFile(path.join(directory, 'cases.json'));
  const frozen = JSON.parse(
      await readFile(path.join(directory, 'freeze.json')),
    ),
    data = JSON.parse(bytes);
  assert.equal(digest(bytes), frozen.casesSha256);
  assert.equal(data.schema, 'answer-completeness-crosscheck-v1');
  assert.equal(data.cases.length, 6);
  assert.equal(new Set(data.cases.map((c) => c.id)).size, 6);
  assert.equal(
    data.cases.filter((c) => c.expectedStatus === 'insufficient').length,
    1,
  );
  for (const row of data.cases) {
    assert.ok(row.source && row.question);
    assert.ok(
      Array.isArray(row.requiredFacts) &&
        Array.isArray(row.forbiddenFacts),
    );
  }
  assert.ok(data.cases.some((c) => c.id === 'date-not-recorded'));
  assert.ok(data.cases.some((c) => c.id === 'refund-sign'));
  const damaged = Buffer.from(bytes);
  damaged[0] = 0;
  assert.notEqual(digest(damaged), frozen.casesSha256);
});
test('generation prompt receives only question/source, never review labels or frozen answers', () => {
  const prompt = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const item = {
    documentId: 'local',
    chunkIndex: 0,
    title: 'unrelated case',
    content: '该事项尚未批准。',
    sources: ['keyword'],
  };
  const text = prompt.build('是否已经批准？', [item]);
  assert.ok(text.includes('该事项尚未批准。'));
  assert.ok(
    !text.includes('requiredFacts') &&
      !text.includes('forbiddenFacts') &&
      !text.includes('expectedStatus'),
  );
  for (const answer of [
    '264万元',
    '9万元',
    '2026-11-04',
    '420元',
    '128万元',
  ])
    assert.ok(!text.includes(answer));
});
