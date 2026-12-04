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
