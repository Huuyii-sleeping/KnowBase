const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { validateConfig } = require('./shadow-runtime.cjs');
const { main } = require('./run-m1.cjs');
const valid = () => ({
  runId: randomUUID(),
  dimensions: 768,
  spaceId: 'a'.repeat(64),
  userId: randomUUID(),
  documentIds: [randomUUID()],
  esIndex: 'shadow_chunks',
  postgresUrl: 'postgresql://unused',
  esNode: 'http://127.0.0.1:1',
  milvusAddress: '127.0.0.1:1',
});
test('explicit run derives its own isolated collection and validates scope', () => {
  const c = valid();
  assert.equal(
    validateConfig(c).collection,
    'kb_shadow_' + c.runId.replaceAll('-', ''),
  );
  for (const patch of [
    { dimensions: 0 },
    { spaceId: 'x' },
    { userId: 'bad' },
    { documentIds: [] },
    { documentIds: ['bad'] },
    { runId: 'prod' },
    { esIndex: '../secret' },
  ])
    assert.throws(() => validateConfig({ ...c, ...patch }));
});
test('default preview does not connect even with unreachable databases, reports no secrets, and refuses overwrite', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'm1-preview-'));
  try {
    const config = valid();
    config.postgresUrl = 'postgresql://secret-password@127.0.0.1:1/db';
    await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(config));
    const args = [path.join(dir, 'config.json'), path.join(dir, 'report.json')];
    await main(args);
    const raw = await fs.readFile(args[1], 'utf8'),
      report = JSON.parse(raw);
    assert.equal(report.plan.mode, 'preview');
    assert.equal(report.plan.paidModelCalls, 0);
    assert.equal(report.documents.length, 0);
    assert.ok(!raw.includes('secret-password'));
    assert.ok(!raw.includes('postgresql'));
    await assert.rejects(main(args), /EEXIST/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('paired search uses equal vector/budget and drops comparisons if source changes', async () => {
  const { compareQuery } = require('./shadow-compare.cjs');
  const c = valid(),
    snapshot = {
      documentId: c.documentIds[0],
      version: 1,
      contentId: randomUUID(),
      generation: randomUUID(),
    };
  let calls = 0,
    change = false;
  const hit = {
    ...snapshot,
    physicalId: 'physical',
    score: 0.9,
    content: 'evidence',
  };
  const runtime = {
    config: { ...c, dimensions: 2 },
    user: { id: c.userId },
    sources: {
      current: async () => (++calls === 2 && change ? [] : [snapshot]),
    },
    manifests: { ready: async () => [snapshot] },
    target: {
      search: async (v, k, s) => {
        assert.deepEqual(v, [1, 0]);
        assert.equal(k, 5);
        assert.deepEqual(s, [snapshot]);
        return [hit];
      },
    },
    exporter: { hydrate: async (hits) => hits },
    es: {
      search: async (request) => {
        assert.equal(request.knn.k, 5);
        assert.deepEqual(request.knn.query_vector, [1, 0]);
        return {
          hits: {
            hits: [
              {
                _id: 'physical',
                _score: 0.9,
                _source: {
                  document_id: snapshot.documentId,
                  document_version: 1,
                  generation_id: snapshot.generation,
                  chunk_index: 0,
                  content: 'evidence',
                  ingestion: { embeddingFingerprint: c.spaceId },
                },
              },
            ],
          },
        };
      },
    },
  };
  const order = [];
  const esSearch = runtime.es.search,
    milvusSearch = runtime.target.search;
  runtime.es.search = async (...args) => {
    order.push('elasticsearch');
    return esSearch(...args);
  };
  runtime.target.search = async (...args) => {
    order.push('milvus');
    return milvusSearch(...args);
  };
  const result = await compareQuery(runtime, [1, 0], 5);
  assert.deepEqual(order, ['elasticsearch', 'milvus']);
  calls = 0;
  order.length = 0;
  const reverse = await compareQuery(runtime, [1, 0], 5, 'milvus');
  assert.deepEqual(order, ['milvus', 'elasticsearch']);
  assert.deepEqual(reverse.shared, result.shared);
  await assert.rejects(compareQuery(runtime, [1, 0], 5, 'unknown'), /order/);
  assert.deepEqual(result.shared, ['physical']);
  assert.deepEqual(result.lost, []);
  calls = 0;
  change = true;
  await assert.rejects(compareQuery(runtime, [1, 0], 5), /scope changed/);
  await assert.rejects(compareQuery(runtime, [1, 0], 101), /TopK/);
});
