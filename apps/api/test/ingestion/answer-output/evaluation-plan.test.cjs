const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluationPlan, cliOptions } = require('./evaluation-plan.cjs');
const cases = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

test('preview is the default, development is single-pass, and model is explicit', () => {
  const plan = evaluationPlan(cases, { model: 'deepseek-flash' });
  assert.equal(plan.execute, false);
  assert.equal(plan.repeats, 1);
  assert.equal(plan.positions, 3);
  assert.equal(plan.model, 'deepseek-flash');
  assert.equal(plan.semanticAcceptance, 'not-verified');
  assert.throws(() => evaluationPlan(cases), /Explicit --model/);
});

test('development subsets preserve frozen order; acceptance cannot quietly skip cases or repeats', () => {
  const dev = evaluationPlan(cases, {
    model: 'deepseek-flash',
    cases: 'c,a',
    execute: true,
  });
  assert.deepEqual(dev.caseIds, ['a', 'c']);
  const full = evaluationPlan(cases, {
    model: 'deepseek-flash',
    profile: 'acceptance',
  });
  assert.deepEqual(full.caseIds, ['a', 'b', 'c']);
  assert.equal(full.repeats, 3);
  assert.equal(full.maximumGenerationCallsWithoutBudget, 18);
  assert.throws(
    () =>
      evaluationPlan(cases, { model: 'deepseek-v4-pro', execute: true }),
    /only deepseek-flash/,
  );
  for (const options of [
    { profile: 'unknown' },
    { profile: 'acceptance', cases: 'a' },
    { cases: 'missing' },
    { cases: 'a,a' },
    { cases: '' },
    { 'max-calls': '0' },
    { 'max-tokens': 'NaN' },
    { 'max-tokens': '1.1' },
  ])
    assert.throws(() =>
      evaluationPlan(cases, { model: 'deepseek-flash', ...options }),
    );
});

test('CLI refuses unknown flags and parses explicit execute/model/budgets', () => {
  const parsed = cliOptions([
    'out',
    'data',
    '--model',
    'deepseek-flash',
    '--cases',
    'a',
    '--max-calls',
    '2',
    '--max-tokens',
    '10000',
    '--execute',
  ]);
  const plan = evaluationPlan(cases, parsed.options);
  assert.equal(plan.maxCalls, 2);
  assert.equal(plan.maxTokens, 10000);
  assert.equal(plan.execute, true);
  assert.equal(parsed.output, 'out');
  assert.equal(parsed.directory, 'data');
  assert.throws(() => cliOptions(['--execut']));
  assert.throws(() => cliOptions(['a', 'b', 'c']));
});
