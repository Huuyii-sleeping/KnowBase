const assert = require('node:assert/strict');
const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { digest } = require('../protocol/validate.cjs');

async function frozenCases(directory) {
  const bytes = await readFile(path.join(directory, 'cases.json'));
  const frozen = JSON.parse(
    await readFile(path.join(directory, 'freeze.json')),
  );
  assert.equal(
    digest(bytes),
    frozen.casesSha256,
    'Crosscheck input changed after freeze',
  );
  const data = JSON.parse(bytes);
  assert.equal(data.schema, 'answer-completeness-crosscheck-v1');
  assert.ok(Array.isArray(data.cases) && data.cases.length);
  const ids = new Set();
  for (const item of data.cases) {
    assert.match(item.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(!ids.has(item.id), 'Duplicate crosscheck id');
    ids.add(item.id);
    for (const field of ['question', 'source'])
      assert.ok(
        typeof item[field] === 'string' && item[field].trim(),
        'Missing crosscheck question/source',
      );
    assert.ok(
      ['answered', 'insufficient', 'conflict'].includes(
        item.expectedStatus,
      ),
    );
    for (const field of ['requiredFacts', 'forbiddenFacts'])
      assert.ok(
        Array.isArray(item[field]) &&
          item[field].every((s) => typeof s === 'string' && s.trim()),
      );
  }
  return { cases: data.cases, sha256: digest(bytes) };
}
module.exports = { frozenCases };
