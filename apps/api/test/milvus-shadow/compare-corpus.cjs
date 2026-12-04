const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { randomUUID } = require('node:crypto');
const {
  openShadow,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  compareQuery,
} = require('../../../../tools/modernization/shadow-compare.cjs');
const { seedDocument: seed, seedChunks } = require('./fixtures.cjs');
async function compareCorpus(config) {
  const seedDocument = (r, snapshot) => seed(r, snapshot, config.userId);
  const file = process.env.M1_VECTOR_FIXTURE;
  assert.ok(
    file,
    'Set M1_VECTOR_FIXTURE to explicitly prepared local embedding fixture',
  );
  const data = JSON.parse(await fs.readFile(file));
  assert.equal(
    data.sourceSha256,
    '1ad3b43f251bfe5aa14fb7a25306d7b3cfa3652ae0534b98b976e19054ca7175',
  );
  assert.equal(data.dimensions, 768);
  assert.equal(data.documents.length, 40);
  assert.equal(data.queries.length, 32);
  const sourceBytes = await fs.readFile(
    path.resolve(
      __dirname,
      '../../../../benchmarks/rag-modernization-v1/legacy32.json',
    ),
  );
  assert.equal(
    createHash('sha256').update(sourceBytes).digest('hex'),
    data.sourceSha256,
  );
  const frozen = JSON.parse(sourceBytes);
  assert.deepEqual(
    data.documents.map(({ id, file, title, text }) => ({
      id,
      file,
      title,
      text,
    })),
    frozen.documents,
  );
  assert.deepEqual(
    data.queries.map(({ vector, ...item }) => item),
    frozen.cases,
  );

  const r = await openShadow({
    ...config,
    runId: randomUUID(),
    spaceId: data.spaceId,
    dimensions: 768,
    esIndex: 'm1_corpus',
    documentIds: data.documents.map((d) => d.documentId),
  });
  const report = {
    scope: 'synthetic-exposed-32; vector backend comparison only',
    spaceId: data.spaceId,
    revision: data.revision,
    chunkStrategy: data.chunkStrategy,
    documents: 40,
    chunks: 0,
    queryCount: 32,
    paidModelCalls: 0,
    comparisons: [],
  };
  try {
    await r.target.initialize();
    for (const doc of data.documents) {
      const s = {
        documentId: doc.documentId,
        contentId: doc.contentId,
        generation: doc.generation,
        version: 1,
      };
      await seedDocument(r, s);
      const rows = doc.chunks.map((c, i) => ({
        ...s,
        chunkIndex: i,
        physicalId: `${s.documentId}:v1:c${i}:${s.generation}`,
        logicalChunkId: `${s.documentId}:v1:c${i}`,
        content: c.content,
        contentHash: c.contentHash,
        embedding: c.embedding,
        embeddingSpaceId: data.spaceId,
      }));
      report.chunks += rows.length;
      await seedChunks(r, rows);
      await r.backfill.backfill(r.config.runId, r.user, s);
    }
    const vectors = new Map(
      data.documents.flatMap((doc) =>
        doc.chunks.map((chunk, index) => [
          `${doc.documentId}:v1:c${index}:${doc.generation}`,
          chunk.embedding.map(Math.fround),
        ]),
      ),
    );
    const cosine = (a, b) =>
      a.reduce((sum, value, index) => sum + value * b[index], 0) /
      Math.sqrt(
        a.reduce((sum, value) => sum + value * value, 0) *
          b.reduce((sum, value) => sum + value * value, 0),
      );
    const docIds = new Map(data.documents.map((d) => [d.id, d.documentId]));
    for (const item of data.queries) {
      const paired = await compareQuery(r, item.vector, 10);
      const coverage = (hits) =>
        item.evidence.map((e) =>
          hits.some(
            (h) =>
              h.documentId === docIds.get(e.document) &&
              h.content.includes(e.quote),
          ),
        );
      const esEvidence = coverage(paired.elasticsearch),
        milvusEvidence = coverage(paired.milvus);
      const scores = paired.milvus
        .filter((h) =>
          paired.elasticsearch.some((e) => e.physicalId === h.physicalId),
        )
        .map((h) =>
          Math.abs(
            h.score -
              paired.elasticsearch.find((e) => e.physicalId === h.physicalId)
                .score,
          ),
        );
      for (const hit of paired.milvus) {
        const expected =
          (1 +
            cosine(item.vector.map(Math.fround), vectors.get(hit.physicalId))) /
          2;
        assert.ok(
          Math.abs(hit.score - expected) < 0.00001,
          'Milvus normalization differs from float cosine',
        );
      }
      report.comparisons.push({
        queryId: item.id,
        kind: item.kind,
        evidence: item.evidence.length,
        esCovered: esEvidence.filter(Boolean).length,
        milvusCovered: milvusEvidence.filter(Boolean).length,
        esEvidence,
        milvusEvidence,
        esMs: paired.esMs,
        milvusMs: paired.milvusMs,
        lost: paired.lost,
        added: paired.added,
        maxScoreDelta: Math.max(0, ...scores),
        es: paired.elasticsearch.map(({ content, ...hit }) => hit),
        milvus: paired.milvus.map(({ content, ...hit }) => hit),
      });
    }
    const reportFile = process.env.M1_COMPARISON_REPORT;
    assert.ok(reportFile, 'Set M1_COMPARISON_REPORT');
    await fs.writeFile(reportFile, JSON.stringify(report, null, 2), {
      flag: 'wx',
    });
    for (const item of report.comparisons)
      assert.deepEqual(
        item.milvusEvidence,
        item.esEvidence,
        `Evidence identity differs: ${item.queryId}`,
      );

    assert.equal(
      (
        await r.source.query(
          "SELECT count(*)::integer AS n FROM kh_vector_shadow WHERE run_id=$1 AND state='ready'",
          [r.config.runId],
        )
      )[0].n,
      40,
    );
  } finally {
    await r.close();
  }
}
module.exports = { compareCorpus };
