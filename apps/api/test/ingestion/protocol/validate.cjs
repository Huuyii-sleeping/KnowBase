const assert = require('node:assert/strict');
const { readFile, realpath } = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const digest = (value) => createHash('sha256').update(value).digest('hex');
async function localFile(root, relative) {
  assert.equal(typeof relative, 'string', 'Expected relative file path');
  assert.ok(
    relative &&
      !path.isAbsolute(relative) &&
      !relative.split(/[\\/]/).includes('..'),
    'Unsafe dataset path',
  );
  const base = await realpath(root);
  const target = await realpath(path.join(base, relative));
  assert.ok(target.startsWith(base + path.sep), 'Dataset path escapes root');
  return readFile(target);
}
const list = (value) => Array.isArray(value) && value.length > 0;
const text = (value) => typeof value === 'string' && value.trim().length > 0;
async function validateCorpus(directory) {
  const corpus = JSON.parse(await localFile(directory, 'corpus.json'));
  assert.equal(corpus.schema, 'acceptance-corpus-v1');
  assert.ok(list(corpus.documents));
  assert.ok(
    text(corpus.provenance) &&
      corpus.provenance.startsWith('authored-synthetic-'),
  );
  const documents = new Map();
  for (const item of corpus.documents) {
    assert.ok(
      text(item.id) && !documents.has(item.id),
      'Duplicate/invalid document ID',
    );
    assert.ok(['PUBLISHED', 'DRAFT'].includes(item.status));
    assert.ok(['TEAM', 'PRIVATE'].includes(item.visibility));
    assert.equal(item.source, corpus.provenance);
    assert.equal(item.exposure, 'authored-and-reviewed-not-inferred');
    documents.set(item.id, {
      ...item,
      body: (await localFile(directory, item.file)).toString('utf8'),
    });
  }
  await localFile(directory, corpus.background);
  const questions = JSON.parse(await localFile(directory, corpus.questions));
  assert.equal(questions.schema, 'acceptance-questions-v1');
  assert.ok(list(questions.cases));
  const ids = new Set();
  for (const q of questions.cases) {
    assert.ok(text(q.id) && !ids.has(q.id), 'Duplicate/invalid question ID');
    ids.add(q.id);
    assert.equal(q.actor, 'team-reader');
    assert.equal(q.split, 'prospective-synthetic');
    assert.ok(text(q.question));
    assert.ok(['answered', 'insufficient'].includes(q.expectedStatus));
    assert.ok(Array.isArray(q.requiredFacts) && q.requiredFacts.every(text));
    assert.ok(Array.isArray(q.evidence));
    if (q.expectedStatus === 'answered')
      assert.ok(
        list(q.requiredFacts) && list(q.evidence),
        'Answered question needs facts and evidence',
      );
    for (const evidence of q.evidence) {
      const doc = documents.get(evidence.document);
      assert.ok(
        doc && text(evidence.quote) && doc.body.includes(evidence.quote),
        'Gold quote not in source',
      );
      assert.ok(
        doc.status === 'PUBLISHED' && doc.visibility === 'TEAM',
        'Gold evidence inaccessible to actor',
      );
    }
    assert.ok(
      Array.isArray(q.forbiddenDocuments) &&
        Array.isArray(q.forbiddenAnswerSpans),
    );
    for (const id of q.forbiddenDocuments) {
      const doc = documents.get(id);
      assert.ok(
        doc && (doc.status === 'DRAFT' || doc.visibility === 'PRIVATE'),
        'Invalid negative document',
      );
      assert.ok(!q.evidence.some((e) => e.document === id));
    }
    for (const span of q.forbiddenAnswerSpans)
      assert.ok(
        text(span) &&
          q.forbiddenDocuments.some((id) =>
            documents.get(id).body.includes(span),
          ),
        'Negative sentinel missing',
      );
  }
  return {
    documents: documents.size,
    questions: ids.size,
    answered: questions.cases.filter((q) => q.expectedStatus === 'answered')
      .length,
    insufficient: questions.cases.filter(
      (q) => q.expectedStatus === 'insufficient',
    ).length,
  };
}
function validateProtocol(p) {
  assert.equal(p.schema, 'ingestion-acceptance-protocol-v1');
  assert.equal(p.status, 'protocol-only-no-model-evaluation');
  assert.match(p.baselineCommit, /^[a-f0-9]{40}$/);
  assert.ok(p.configuration.RAG_CHUNK_OVERLAP < p.configuration.RAG_CHUNK_SIZE);
  assert.equal(p.configuration.IMAGE_ANALYSIS_MODE, 'ocr');
  assert.equal(p.configuration.RAG_RERANKER, 'bge');
  assert.equal(p.quality.repeats, 3);
  assert.ok(Object.values(p.quality.hardGates).every((value) => value === 0));
  assert.ok(
    Object.values(p.quality.floors).every((value) => value > 0 && value <= 1),
  );
  assert.equal(p.identities.bge.fallbackAllowedForQualityPass, false);
  assert.equal(p.capacity.mode, 'exploratory-no-production-SLA');
  assert.equal(p.capacity.deploymentResources, null);
  assert.equal(p.capacity.productionP95Seconds, null);
  assert.equal(p.capacity.productionFailureRateBudget, null);
  assert.equal(p.recovery.mode, 'isolated-lab-target-not-production-SLO');
  assert.equal(p.recovery.productionRpoSeconds, null);
  assert.equal(p.recovery.productionRtoSeconds, null);
  assert.ok(
    Number.isInteger(p.recovery.labRtoSeconds) && p.recovery.labRtoSeconds > 0,
  );
}
module.exports = { digest, localFile, validateCorpus, validateProtocol };
