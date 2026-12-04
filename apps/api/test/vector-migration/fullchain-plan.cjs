const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  requireFlash,
} = require('../ingestion/answer-output/evaluation-model.cjs');
const root = path.resolve(__dirname, '../../../..');
async function inputPlan(options) {
  requireFlash(options.model);
  assert.equal(
    options.profile,
    'acceptance',
    'This final acceptance uses the complete 32-case, three-repeat suite',
  );
  assert.ok(Number.isSafeInteger(options.maxCalls) && options.maxCalls > 0);
  assert.ok(Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0);
  const corpusBytes = await fs.readFile(
    path.join(root, 'benchmarks/rag-modernization-v1/legacy32.json'),
  );
  const vectorBytes = await fs.readFile(options.vectors);
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const baseline = JSON.parse(
    await fs.readFile(
      path.join(root, 'docs/baselines/modernization-m1-2026-12-02.json'),
    ),
  );
  assert.equal(sha(corpusBytes), baseline.artifacts.legacyCorpusSha256);
  assert.equal(sha(vectorBytes), baseline.artifacts.vectorsSha256);
  const corpus = JSON.parse(corpusBytes),
    vectors = JSON.parse(vectorBytes);
  assert.deepEqual(
    vectors.queries.map(({ vector, ...item }) => item),
    corpus.cases,
  );
  assert.deepEqual(
    vectors.documents.map(({ id, file, title, text }) => ({
      id,
      file,
      title,
      text,
    })),
    corpus.documents,
  );
  return {
    vectors,
    plan: {
      schema: 'm2-fullchain-acceptance-plan-v1',
      model: options.model,
      profile: options.profile,
      cases: corpus.cases.map((c) => c.id),
      rounds: 3,
      backends: ['elasticsearch', 'milvus'],
      positions: 192,
      maxCalls: options.maxCalls,
      maxTokens: options.maxTokens,
      thinking: 'disabled',
      maxOutputTokens: 4096,
      corpusSha256: sha(corpusBytes),
      vectorsSha256: sha(vectorBytes),
      embeddingSpaceId: vectors.spaceId,
      dimensions: vectors.dimensions,
      bgeRevision: 'e099d4b9cdbd291b1569d416f19aaa6523570bc3',
      scope:
        'real HTTP answer controller/services, real ES/Milvus + BGE + DeepSeek; fixed query vectors; graph intentionally empty',
      semanticAcceptance:
        'requires manual review; automatic quote membership is not entailment',
    },
  };
}
module.exports = { inputPlan, root };
