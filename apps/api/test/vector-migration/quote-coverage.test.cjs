const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  frozenContexts,
  readInputs,
  sha,
} = require('./quote-coverage-input.cjs');
test('input reader verifies both frozen artifacts and rejects changed bytes', async () => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const dir = await fs.mkdtemp(
    path.join(require('node:os').tmpdir(), 'quote-coverage-'),
  );
  try {
    const input = JSON.stringify({ records: [] }),
      corpus = JSON.stringify({ cases: [] });
    const files = ['report.json', 'corpus.json', 'baseline.json'].map((name) =>
      path.join(dir, name),
    );
    await fs.writeFile(files[0], input);
    await fs.writeFile(files[1], corpus);
    await fs.writeFile(
      files[2],
      JSON.stringify({
        rawReportSha256: sha(input),
        plan: { corpusSha256: sha(corpus) },
      }),
    );
    assert.deepEqual((await readInputs(...files)).report, { records: [] });
    await fs.appendFile(files[0], ' ');
    await assert.rejects(readInputs(...files));
    await fs.writeFile(files[0], input);
    await fs.appendFile(files[1], ' ');
    await assert.rejects(readInputs(...files));
  } finally {
    await fs.rm(dir, { recursive: true });
  }
});

test('comparison rejects disallowed models before archive or provider setup', async () => {
  const { run } = require('./quote-coverage.cjs');
  await assert.rejects(run('/does-not-exist', { model: 'deepseek-v4-pro' }));
});
test('fixed-context comparison preserves sources and date while keeping gold out of model input', () => {
  const baseline = '当前参考日期（UTC）：2026-12-03。\n问题';
  const items = [{ content: '来源原文' }];
  const report = {
    records: [
      {
        round: 1,
        queryId: 'case',
        trace: { bgeSelected: true, context: { items, prompt: baseline } },
      },
    ],
  };
  const corpus = {
    cases: [{ id: 'case', question: '问题', facts: ['secret-gold'] }],
  };
  const prompts = {
    build: (question, sources) => {
      assert.equal(sources, items);
      return '当前参考日期（UTC）：2026-12-04。\n' + question + '\n\n覆盖核对';
    },
  };
  const rows = frozenContexts(report, corpus, prompts, ['case']);
  assert.equal(rows[0].items, items);
  assert.equal(rows[0].candidate, baseline + '\n\n覆盖核对');
  assert.ok(!rows[0].candidate.includes('secret-gold'));
  for (const ids of [['unknown'], ['case', 'case'], []])
    assert.throws(() => frozenContexts(report, corpus, prompts, ids));
  report.records[0].trace.bgeSelected = false;
  assert.throws(() => frozenContexts(report, corpus, prompts, ['case']));
});
test('comparison rejects unintended prompt changes instead of treating them as coverage-only', () => {
  const report = {
    records: [
      {
        round: 1,
        queryId: 'a',
        trace: {
          bgeSelected: true,
          context: {
            items: [{}],
            prompt: '当前参考日期（UTC）：2026-12-03。\nold',
          },
        },
      },
    ],
  };
  assert.throws(() =>
    frozenContexts(
      report,
      { cases: [{ id: 'a', question: 'q' }] },
      { build: () => 'different' },
      ['a'],
    ),
  );
});
