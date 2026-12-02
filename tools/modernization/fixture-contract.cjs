// Pure benchmark contracts; callers supply fixture text and persistence.
const assert = require('node:assert/strict');
const path = require('node:path');
function localPath(base, relative) {
  assert.equal(typeof relative, 'string');
  assert.ok(
    relative && !path.isAbsolute(relative),
    'Expected relative fixture path',
  );
  const result = path.resolve(base, relative);
  assert.ok(
    result.startsWith(path.resolve(base) + path.sep),
    'Fixture path escapes directory',
  );
  return result;
}
function validateDevelopment(data, readSource) {
  assert.equal(data.schema, 'modernization-development-v1');
  assert.equal(data.origin, 'assistant-authored-synthetic');
  const sources = new Map();
  for (const source of data.sources) {
    assert.ok(!sources.has(source.id), 'Duplicate source');
    assert.ok(['markdown', 'visual-source-svg'].includes(source.kind));
    assert.ok(['PUBLIC', 'PRIVATE'].includes(source.visibility));
    assert.equal(source.version, 1);
    sources.set(source.id, { ...source, text: readSource(source.file) });
  }
  const cases = new Set();
  const capabilities = {};
  for (const item of data.cases) {
    assert.ok(!cases.has(item.id), 'Duplicate case');
    cases.add(item.id);
    assert.equal(item.split, 'development-exposed');
    assert.equal(item.status, 'fixture-validated-not-system-evaluated');
    assert.ok(
      ['answered', 'insufficient', 'conflict', 'blocked'].includes(
        item.expectedStatus,
      ),
    );
    assert.ok(['parent', 'agent', 'graph', 'image'].includes(item.capability));
    assert.ok(['reader', 'admin'].includes(item.actor));
    capabilities[item.capability] = (capabilities[item.capability] ?? 0) + 1;
    if (item.expectedStatus === 'answered') {
      assert.ok(
        item.evidence.length && item.requiredFacts.length,
        'Answered fixture needs evidence and facts',
      );
    }
    for (const evidence of item.evidence) {
      const source = sources.get(evidence.sourceId);
      assert.ok(source, 'Unknown source');
      assert.ok(
        evidence.quote.trim() && source.text.includes(evidence.quote),
        'Quote missing from fixture',
      );
      assert.ok(
        source.visibility === 'PUBLIC' || item.actor === 'admin',
        'Fixture exposes private evidence',
      );
    }
    if (item.expectedStatus === 'blocked')
      assert.ok(
        item.forbiddenFacts.length,
        'Blocked fixture needs forbidden output',
      );
  }
  assert.deepEqual(capabilities, { parent: 4, agent: 4, graph: 4, image: 4 });
  return {
    sources: sources.size,
    cases: cases.size,
    capabilities,
    systemEvaluation: 'not-run',
  };
}
function validateLegacy(data) {
  const documents = new Map(data.documents.map((item) => [item.id, item]));
  assert.equal(documents.size, 40);
  assert.equal(data.cases.length, 32);
  assert.equal(new Set(data.cases.map((item) => item.id)).size, 32);
  for (const item of data.cases) {
    for (const evidence of item.evidence) {
      assert.ok(
        documents.get(evidence.document)?.text.includes(evidence.quote),
        'Legacy evidence drift',
      );
    }
  }
  return {
    documents: documents.size,
    questions: data.cases.length,
    exposure: 'historical-regression-not-blind',
  };
}

module.exports = { localPath, validateDevelopment, validateLegacy };
