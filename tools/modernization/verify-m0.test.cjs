const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  localPath,
  validateDevelopment,
  validateLegacy,
} = require('./fixture-contract.cjs');
const { verify } = require('./verify-m0.cjs');
const root = path.resolve(__dirname, '../..');
const base = path.join(root, 'benchmarks/rag-modernization-v1');
const load = () =>
  JSON.parse(fs.readFileSync(path.join(base, 'development.json')));
const read = (file) => fs.readFileSync(localPath(base, file), 'utf8');
test('the frozen baseline is verifiable without starting models or infrastructure', () => {
  const result = verify();
  assert.equal(result.externalModelCalls, 0);
  assert.equal(result.development.cases, 16);
  assert.equal(result.legacy.questions, 32);
});
test('legacy regression preserves exact document evidence', () => {
  const data = JSON.parse(fs.readFileSync(path.join(base, 'legacy32.json')));
  assert.equal(validateLegacy(data).documents, 40);
  data.cases[0].evidence[0].quote = 'fabricated gold';
  assert.throws(() => validateLegacy(data), /Legacy evidence drift/);
});
test('rejects paths outside the benchmark', () => {
  for (const file of ['../secret', '/tmp/secret', 'sources/../../secret']) {
    assert.throws(() => localPath(base, file));
  }
});
test('rejects duplicated cases, unknown source and fabricated evidence', () => {
  const duplicated = load();
  duplicated.cases.push(duplicated.cases[0]);
  assert.throws(() => validateDevelopment(duplicated, read), /Duplicate case/);
  const missing = load();
  missing.cases[0].evidence[0].sourceId = 'absent';
  assert.throws(() => validateDevelopment(missing, read), /Unknown source/);
  const wrong = load();
  wrong.cases[0].evidence[0].quote = 'invented evidence';
  assert.throws(() => validateDevelopment(wrong, read), /Quote missing/);
});
test('rejects private golden evidence assigned to an ordinary reader', () => {
  const data = load();
  data.cases.find((item) => item.id === 'graph-homonym').actor = 'reader';
  assert.throws(() => validateDevelopment(data, read), /private evidence/);
});
test('does not let fixture validation become a claimed model evaluation', () => {
  const data = load();
  data.cases[0].status = 'model-passed';
  assert.throws(() => validateDevelopment(data, read));
});
