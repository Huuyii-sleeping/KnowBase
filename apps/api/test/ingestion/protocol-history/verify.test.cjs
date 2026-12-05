const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compareWorkingInputs } = require('./verify.cjs');
const { digest } = require('../protocol/validate.cjs');

function fixture() {
  const files = {
    'pnpm-lock.yaml': digest('old lock'),
    '.env.example': digest('old deployment defaults'),
    'corpus.json': digest('original input'),
  };
  return {
    baselineCommit: 'fixed',
    files,
    inventorySha256: digest(JSON.stringify(files)),
  };
}

test('preserves the frozen record while accepting a distinct current dependency identity', () => {
  const frozen = fixture(),
    current = structuredClone(frozen);
  current.files['pnpm-lock.yaml'] = digest('new UI dependencies');
  current.inventorySha256 = digest(JSON.stringify(current.files));
  compareWorkingInputs(current, frozen);
  assert.equal(current.files['pnpm-lock.yaml'], digest('new UI dependencies'));
  assert.equal(frozen.files['pnpm-lock.yaml'], digest('old lock'));
});

test('rejects modified inputs, new inputs and baseline drift', () => {
  for (const edit of [
    (value) => {
      value.files['corpus.json'] = digest('changed');
    },
    (value) => {
      value.files['extra.json'] = digest('added');
    },
    (value) => {
      delete value.files['corpus.json'];
    },
    (value) => {
      value.baselineCommit = 'changed';
    },
  ]) {
    const frozen = fixture(),
      current = structuredClone(frozen);
    edit(current);
    current.inventorySha256 = digest(JSON.stringify(current.files));
    assert.throws(() => compareWorkingInputs(current, frozen));
  }
});

test('requires a current dependency fingerprint', () => {
  const frozen = fixture(),
    current = structuredClone(frozen);
  delete current.files['pnpm-lock.yaml'];
  assert.throws(() => compareWorkingInputs(current, frozen));
});

test('checks current deployment defaults independently of the frozen environment', () => {
  const frozen = fixture();
  const current = structuredClone(frozen);
  current.files['.env.example'] = digest('new deployment defaults');
  compareWorkingInputs(current, frozen);
  delete current.files['.env.example'];
  assert.throws(() => compareWorkingInputs(current, frozen));
});
