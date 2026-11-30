const assert = require('node:assert/strict');
const { parseArgs } = require('node:util');
const { requireFlash } = require('./evaluation-model.cjs');

function cliOptions(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      execute: { type: 'boolean', default: false },
      profile: { type: 'string', default: 'development' },
      model: { type: 'string' },
      cases: { type: 'string' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
    },
  });
  assert.ok(
    positionals.length <= 2,
    'Expected NEW_OUTPUT and optional DATASET_DIRECTORY',
  );
  return {
    output: positionals[0],
    directory: positionals[1],
    options: values,
  };
}

function evaluationPlan(cases, options = {}) {
  const profile = options.profile || 'development';
  assert.ok(
    ['development', 'acceptance'].includes(profile),
    'Invalid evaluation profile',
  );
  const model = options.model?.trim();
  assert.ok(
    model && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(model),
    'Explicit --model is required; no implicit Pro fallback',
  );
  requireFlash(model);
  let selected = cases;
  if (options.cases !== undefined) {
    assert.equal(
      profile,
      'development',
      'Acceptance requires the complete frozen suite',
    );
    const ids = options.cases.split(',');
    assert.ok(
      ids.length &&
        new Set(ids).size === ids.length &&
        ids.every((id) => cases.some((c) => c.id === id)),
      'Unknown, empty or duplicate case id',
    );
    selected = cases.filter((c) => ids.includes(c.id));
  }
  const repeats = profile === 'acceptance' ? 3 : 1;
  const positions = selected.length * repeats;
  const positive = (value, fallback) => {
    const number = value === undefined ? fallback : Number(value);
    assert.ok(
      Number.isSafeInteger(number) && number > 0,
      'Budget must be a positive integer',
    );
    return number;
  };
  return {
    schema: 'answer-evaluation-plan-v1',
    profile,
    model,
    execute: options.execute === true,
    caseIds: selected.map((c) => c.id),
    repeats,
    positions,
    maxCalls: positive(options['max-calls'], positions * 2),
    maxTokens: positive(
      options['max-tokens'],
      profile === 'acceptance' ? 150000 : 30000,
    ),
    maximumGenerationCallsWithoutBudget: positions * 2,
    semanticAcceptance: 'not-verified',
    scope:
      profile === 'development'
        ? 'Development screening; not frozen acceptance or comparable to three-repeat baseline'
        : 'Full fixed-context three-repeat collection; still requires semantic review and HTTP acceptance',
  };
}
module.exports = { cliOptions, evaluationPlan };
