const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { VectorEnvironment, runtime } = require('./environment.cjs');
const { seedDocument } = require('../milvus-shadow/fixtures.cjs');
test(
  'managed production gateway preserves frozen 32-case evidence at Top10/30 through switch and rollback',
  async () => {
    const file = process.env.M2_VECTOR_FIXTURE,
      output = process.env.M2_CORPUS_REPORT;
    assert.ok(
      file && output,
      'Set M2_VECTOR_FIXTURE and a fresh M2_CORPUS_REPORT',
    );
    const bytes = await fs.readFile(file),
      data = JSON.parse(bytes),
      baseline = require('../../../../docs/baselines/modernization-m1-2026-12-02.json');
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      baseline.artifacts.vectorsSha256,
    );
    const env = new VectorEnvironment();
    env.project = `knowbase-m2-corpus-${process.pid}`;
    let r;
    const report = {
      schema: 'm2-production-gateway-corpus-v1',
      paidModelCalls: 0,
      documents: 40,
      chunks: 89,
      queries: 32,
      checks: [],
    };
    try {
      const endpoints = await env.start();
      r = await runtime(endpoints, data.spaceId, 768);
      const admin = randomUUID();
      await r.source.query(
        "INSERT INTO kh_user(id,username,display_name,password_hash,role)VALUES($1::uuid,$1::text,'admin','unused','ADMIN')",
        [admin],
      );
      const target = await r.switches.prepare(admin);
      for (const doc of data.documents) {
        const s = {
          documentId: doc.documentId,
          version: 1,
          contentId: doc.contentId,
          generation: doc.generation,
        };
        await seedDocument(r, s, admin);
        // Seed through real ES writer to preserve retrieval_text for the hybrid path.
        await r.es.stageChunks(
          doc.documentId,
          doc.generation,
          doc.chunks.map((c, i) => ({
            id: `${doc.documentId}:v1:c${i}`,
            documentId: doc.documentId,
            version: 1,
            chunkIndex: i,
            content: c.content,
            retrievalText: c.retrievalText,
            embedding: c.embedding,
            metadata: {
              strategy: c.strategy,
              contentHash: c.contentHash,
              headingPath: c.headingPath,
              ranges: c.ranges,
              embeddingFingerprint: data.spaceId,
            },
          })),
        );
        await r.migration.backfill(doc.documentId, target.name);
      }
      const ids = new Map(data.documents.map((d) => [d.id, d.documentId])),
        byId = new Map(data.documents.map((d) => [d.documentId, d]));
      const coverage = (item, hits) =>
        item.evidence.map((e) =>
          hits.some(
            (h) =>
              h.documentId === ids.get(e.document) &&
              h.content.includes(e.quote),
          ),
        );
      const before = new Map();
      for (const item of data.queries)
        for (const topK of [10, 30])
          before.set(
            `${item.id}:${topK}`,
            await r.gateway.searchChunks({ queryVector: item.vector, topK }),
          );
      await r.switches.switch(admin, target.name, 'milvus');
      for (const item of data.queries)
        for (const topK of [10, 30]) {
          const es = before.get(`${item.id}:${topK}`),
            mv = await r.gateway.searchChunks({
              queryVector: item.vector,
              topK,
            });
          const esEvidence = coverage(item, es),
            milvusEvidence = coverage(item, mv);
          report.checks.push({
            queryId: item.id,
            topK,
            esEvidence,
            milvusEvidence,
          });
          assert.deepEqual(milvusEvidence, esEvidence, `${item.id} Top${topK}`);
          assert.ok(
            mv.every((h) => h.generation === byId.get(h.documentId).generation),
          );
        }
      await r.switches.switch(admin, target.name, 'elasticsearch');
      for (const item of data.queries) {
        const hits = await r.gateway.searchChunks({
          queryVector: item.vector,
          topK: 10,
        });
        assert.deepEqual(
          coverage(item, hits),
          coverage(item, before.get(`${item.id}:10`)),
        );
      }
      await r.switches.switch(admin, target.name, 'milvus');
      report.status = 'passed';
      report.finalBackend = (await r.routes.current()).backend;
    } finally {
      await r?.close();
      await env.close();
      report.environmentRemoved = true;
      await fs.writeFile(output, JSON.stringify(report, null, 2), {
        flag: 'wx',
      });
    }
  },
  { timeout: 180000 },
);
