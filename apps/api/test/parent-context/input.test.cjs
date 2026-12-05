const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { prepare } = require('./input.cjs');
const { planComparison } = require('./compare.cjs');

test('synthetic pools preserve all original primary blocks, boundaries and budgets while filling missing evidence', async () => {
  const { rows } = await prepare();
  assert.equal(rows.length, 24);
  const child = rows.filter((r) => r.policy === 'child' && r.evidenceCount);
  const fixed = rows.filter((r) => r.policy === 'fixed' && r.evidenceCount);
  assert.equal(child.filter((r) => r.fullEvidence).length, 3);
  assert.equal(fixed.filter((r) => r.fullEvidence).length, 7);
  for (const row of rows) {
    const primary = rows.find((r) => r.id === row.id && r.policy === 'child');
    assert.deepEqual(row.items.slice(0, primary.items.length), primary.items);
    assert.ok(row.items.length <= 10);
    assert.ok(row.promptBytes < 26000);
    if (row.id === 'repeated-title') assert.ok(!row.prompt.includes('999'));
    if (row.id === 'long-section' && row.policy === 'fixed')
      assert.equal(row.added, 0);
  }
});
test('the frozen corpus has unique IDs and every gold quote exists in its own document', async () => {
  const corpus = JSON.parse(
    await fs.readFile('benchmarks/parent-context-v1/corpus.json'),
  );
  assert.equal(
    new Set(corpus.cases.map((q) => q.id)).size,
    corpus.cases.length,
  );
  assert.equal(
    new Set(corpus.documents.map((d) => d.id)).size,
    corpus.documents.length,
  );
  for (const q of corpus.cases) {
    const doc = corpus.documents.find((d) => d.id === q.document);
    assert.ok(doc.text.includes(q.anchor));
    for (const quote of q.evidence) assert.ok(doc.text.includes(quote), q.id);
    if (q.status !== 'answered') assert.equal(q.evidence.length, 0);
  }
});
test('paid comparison refuses other models, unknown profiles and invalid budgets before credentials or archives', async () => {
  for (const options of [
    {
      model: 'deepseek-v4-pro',
      profile: 'development',
      maxCalls: 1,
      maxTokens: 1000,
    },
    {
      model: 'deepseek-flash',
      profile: 'unknown',
      maxCalls: 1,
      maxTokens: 1000,
    },
    {
      model: 'deepseek-flash',
      profile: 'development',
      maxCalls: 0,
      maxTokens: 1000,
    },
  ])
    await assert.rejects(planComparison(options));
});

test('maintained repository documents use exact frozen bytes and production 1000/150 chunks', async () => {
  const { rows, corpusSynthetic, documents } = await prepare({
    corpus: 'benchmarks/parent-context-production-v1/corpus.json',
    policies: ['child', 'fixed'],
  });
  assert.equal(corpusSynthetic, false);
  assert.equal(documents.length, 4);
  assert.equal(rows.length, 16);
  const child = rows.filter((r) => r.policy === 'child');
  const fixed = rows.filter((r) => r.policy === 'fixed');
  assert.equal(
    child.reduce((n, r) => n + r.covered, 0),
    11,
  );
  assert.equal(
    fixed.reduce((n, r) => n + r.covered, 0),
    24,
  );
  assert.ok(fixed.every((r) => r.fullEvidence));
  for (const doc of documents) {
    assert.ok(doc.origin && doc.commit && doc.sha256);
    assert.ok(doc.chunks.every((c) => c.strategy === 'structure-v5:1000:150'));
  }
});

test('private context load probe rejects unbounded requests before database access', () => {
  const { validateProbe } = require('./lifecycle-probe.cjs');
  const request = {
    concurrency: 8,
    count: 24,
    variant: 'expanded',
    items: [],
    question: 'q',
    userId: 'u',
  };
  assert.doesNotThrow(() => validateProbe(request));
  for (const change of [
    { concurrency: 0 },
    { concurrency: 100 },
    { count: -1 },
    { count: 25 },
    { variant: 'other' },
    { items: Array(6).fill({}) },
    { question: 'a'.repeat(1001) },
  ])
    assert.throws(() => validateProbe({ ...request, ...change }));
});
