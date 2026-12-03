const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { VectorEnvironment, runtime } = require('./environment.cjs');
const { document, chunks, stage } = require('./fixtures.cjs');
const {
  shadow,
  load,
  apiRequire,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { hashText, chunksDigest } = shadow('shadow-contract');
const env = new VectorEnvironment(),
  space = hashText('M2 fixture');
let r, endpoints, admin, target;
before(
  async () => {
    endpoints = await env.start();
    r = await runtime(endpoints, space);
    admin = randomUUID();
    await r.source.query(
      "INSERT INTO kh_user(id,username,display_name,password_hash,role)VALUES($1::uuid,$1::text,'admin','unused','ADMIN')",
      [admin],
    );
    target = await r.switches.prepare(admin);
  },
  { timeout: 180000 },
);
after(
  async () => {
    await r?.close();
    await env.close();
  },
  { timeout: 120000 },
);
test(
  'dual-write/readback barrier precedes activation and switch checks entire current corpus',
  async () => {
    const doc = await document(r),
      rows = chunks(doc, space);
    const result = await stage(r, doc, rows);
    assert.ok(result.activated);
    await r.migration.verify(target, await r.routes.snapshots());
    const switched = await r.switches.switch(admin, target.name, 'milvus');
    assert.equal(switched.backend, 'milvus');
    const hits = await r.gateway.searchChunks({
      queryVector: [1, 0],
      topK: 5,
      allowedDocumentIds: [doc.id],
    });
    assert.equal(hits.length, 3);
    assert.ok(hits.every((h) => h.generation === result.generation));
    const keyword = await r.gateway.searchKeywordChunks({
      query: '迁移证据',
      topK: 5,
      allowedDocumentIds: [doc.id],
    });
    assert.ok(keyword.length > 0);
    const legacy = await r.es.searchChunks({
      queryVector: [1, 0],
      topK: 5,
      allowedDocumentIds: [doc.id],
    });
    assert.deepEqual(
      new Set(hits.map((h) => h.id)),
      new Set(legacy.map((h) => h.id)),
    );
  },
  { timeout: 30000 },
);
for (const mode of ['es-write', 'milvus-partial', 'milvus-readback', 'proof'])
  test(
    `failed ${mode} leaves old head and is retryable`,
    async () => {
      const doc = await document(r),
        rows = chunks(doc, space);
      const old = await stage(r, doc, rows);
      const store = await r.catalog.collection(await r.routes.current()),
        esStage = r.es.stageChunks.bind(r.es),
        upsert = store.upsert.bind(store),
        read = store.read.bind(store),
        record = r.proofs.record.bind(r.proofs);
      if (mode === 'es-write')
        r.es.stageChunks = async () => {
          throw Error('injected');
        };
      if (mode === 'milvus-partial')
        store.upsert = async (rows) => {
          await upsert(rows.slice(0, 1));
          throw Error('injected');
        };
      if (mode === 'milvus-readback')
        store.read = async (s) =>
          s.generation === old.generation ? read(s) : [];
      if (mode === 'proof')
        r.proofs.record = async () => {
          throw Error('injected');
        };
      try {
        await assert.rejects(stage(r, doc, rows));
        assert.equal(
          (await r.routes.snapshots([doc.id]))[0].generation,
          old.generation,
        );
      } finally {
        r.es.stageChunks = esStage;
        store.upsert = upsert;
        store.read = read;
        r.proofs.record = record;
      }
      assert.ok((await stage(r, doc, rows)).activated);
    },
    { timeout: 30000 },
  );
test(
  'proof missing or changed content never activates',
  async () => {
    const doc = await document(r),
      rows = chunks(doc, space),
      g = randomUUID();
    await r.es.stageChunks(doc.id, g, rows);
    await assert.rejects(r.heads.activate(doc, 'rag', g), /BARRIER/);
    await stage(r, doc, rows, g);
    const changed = chunks(doc, space);
    changed[0].embedding = [1, 1];
    await assert.rejects(
      r.gateway.stageChunks(doc.id, g, changed, doc),
      /IMMUTABLE/,
    );
    assert.equal(
      (
        await r.gateway.searchChunks({
          queryVector: [1, 0],
          topK: 5,
          allowedDocumentIds: [doc.id],
        })
      ).length,
      3,
    );
  },
  { timeout: 30000 },
);
test(
  'late version update and deletion during stage cannot activate; residual rows remain unqueryable',
  async () => {
    const { Document } = load('documents/entities/document.entity.js');
    for (const mode of ['update', 'delete']) {
      const doc = await document(r),
        rows = chunks(doc, space),
        g = randomUUID();
      const ok = await r.builds.build(
        doc,
        'rag',
        async (generation) => {
          await r.gateway.stageChunks(doc.id, generation, rows, doc);
          if (mode === 'update')
            await r.source.query(
              'UPDATE kh_document SET version=2,content_id=$2 WHERE id=$1',
              [doc.id, randomUUID()],
            );
          else
            await r.source.transaction(async (m) => {
              await r.heads.tombstone(m, doc.id, 2);
              await m.delete(Document, { id: doc.id });
            });
        },
        (generation) => r.gateway.discardGeneration('rag', generation),
        { generation: g, contentId: doc.contentId },
      );
      assert.equal(ok, false);
      assert.deepEqual(
        await r.gateway.searchChunks({
          queryVector: [1, 0],
          topK: 5,
          allowedDocumentIds: [doc.id],
        }),
        [],
      );
    }
  },
  { timeout: 30000 },
);
test(
  'source changes after Milvus search are removed before result hydration can escape',
  async () => {
    const doc = await document(r),
      rows = chunks(doc, space);
    await stage(r, doc, rows);
    const store = await r.catalog.collection(await r.routes.current()),
      original = store.search.bind(store);
    store.search = async (...args) => {
      const hits = await original(...args);
      await r.source.query(
        'UPDATE kh_index_head SET generation=$2 WHERE document_id=$1',
        [doc.id, randomUUID()],
      );
      return hits;
    };
    try {
      assert.deepEqual(
        await r.gateway.searchChunks({
          queryVector: [1, 0],
          topK: 5,
          allowedDocumentIds: [doc.id],
        }),
        [],
      );
    } finally {
      store.search = original;
      await r.source.query('DELETE FROM kh_index_head WHERE document_id=$1', [
        doc.id,
      ]);
    }
  },
  { timeout: 30000 },
);
test(
  'new collection blocks in-flight activation until both collections complete, then switches alias',
  async () => {
    const doc = await document(r),
      rows = chunks(doc, space),
      g = randomUUID();
    await r.gateway.stageChunks(doc.id, g, rows, doc);
    const next = await r.switches.prepare(admin);
    await assert.rejects(r.heads.activate(doc, 'rag', g), /BARRIER/);
    for (const snapshot of await r.routes.snapshots())
      assert.ok(await r.migration.backfill(snapshot.documentId, next.name));
    await r.gateway.stageChunks(doc.id, g, rows, doc);
    assert.ok(await r.heads.activate(doc, 'rag', g));
    await r.switches.switch(admin, next.name, 'milvus');
    assert.equal((await r.routes.current()).name, next.name);
    target = next;
  },
  { timeout: 60000 },
);
test(
  'rollback refuses outdated ES; restore from current Milvus vectors then verify before rollback',
  async () => {
    const snapshot = (await r.routes.snapshots())[0],
      store = await r.catalog.collection(await r.routes.current());
    const rows = await store.read(snapshot),
      digest = chunksDigest(rows);
    await r.es.discardGeneration('rag', snapshot.generation);
    await assert.rejects(
      r.switches.switch(admin, target.name, 'elasticsearch'),
    );
    const inputs = rows.map((c) => ({
      id: c.logicalChunkId,
      documentId: c.documentId,
      version: c.version,
      chunkIndex: c.chunkIndex,
      content: c.content,
      embedding: c.embedding,
      metadata: {
        strategy: 'restore-fixture',
        contentHash: c.contentHash,
        headingPath: [],
        ranges: [],
        embeddingFingerprint: c.embeddingSpaceId,
      },
    }));
    await r.es.stageChunks(snapshot.documentId, snapshot.generation, inputs);
    assert.equal(
      chunksDigest(await r.es.exportChunks(snapshot, true, space)),
      digest,
    );
    assert.equal(
      (await r.switches.switch(admin, target.name, 'elasticsearch')).backend,
      'elasticsearch',
    );
    assert.ok(
      (
        await r.gateway.searchChunks({
          queryVector: [1, 0],
          topK: 5,
          allowedDocumentIds: [snapshot.documentId],
        })
      ).length,
    );
    await r.switches.switch(admin, target.name, 'milvus');
  },
  { timeout: 30000 },
);
test(
  'restore missing Milvus rows from ES into new collection without parsing or embedding',
  async () => {
    const next = await r.switches.prepare(admin),
      snapshots = await r.routes.snapshots();
    for (const snapshot of snapshots)
      await r.migration.backfill(snapshot.documentId, next.name);
    const store = await r.catalog.collection(next);
    await store.remove(snapshots[0]);
    await assert.rejects(
      r.switches.switch(admin, next.name, 'milvus'),
      /RESTORE_REQUIRED/,
    );
    await r.migration.backfill(snapshots[0].documentId, next.name);
    assert.equal(
      (await r.switches.switch(admin, next.name, 'milvus')).backend,
      'milvus',
    );
    target = next;
  },
  { timeout: 60000 },
);

test(
  'migration uses upgrade ledger + real Outbox/RabbitMQ with retry and dispatch fencing',
  async () => {
    const result = await require('./worker-cases.cjs').workerCases(
      r,
      endpoints,
      admin,
    );
    const next = await r.migration.target(result.target);
    for (const snapshot of await r.routes.snapshots())
      await r.migration.backfill(snapshot.documentId, next.name);
    await r.switches.switch(admin, next.name, 'milvus');
    target = next;
  },
  { timeout: 60000 },
);
test(
  'interrupted process can resume staged proof without re-embedding, active generation cleanup is fenced',
  async () => {
    const doc = await document(r),
      rows = chunks(doc, space),
      generation = randomUUID();
    const { fork } = require('node:child_process'),
      { once } = require('node:events'),
      path = require('node:path');
    const child = fork(path.join(__dirname, 'stage-child.cjs'), {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    try {
      const ready = once(child, 'message');
      child.send({ endpoints, space, doc, rows, generation });
      const [message] = await ready;
      assert.equal(message.event, 'staged-before-activation');
    } finally {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    assert.ok(await r.heads.activate(doc, 'rag', generation));
    await r.gateway.discardGeneration('rag', generation);
    assert.equal(
      (
        await r.gateway.searchChunks({
          queryVector: [1, 0],
          topK: 5,
          allowedDocumentIds: [doc.id],
        })
      ).length,
      3,
    );
    const current = await r.routes.current(),
      store = await r.catalog.collection(current);
    const original = store.search.bind(store);
    store.search = async () => {
      throw Error('service unavailable');
    };
    try {
      await assert.rejects(
        r.gateway.searchChunks({
          queryVector: [1, 0],
          topK: 5,
          allowedDocumentIds: [doc.id],
        }),
        /unavailable/,
      );
    } finally {
      store.search = original;
    }
  },
  { timeout: 30000 },
);

test(
  'empty generation can activate, while deletion physically removes all registered Milvus rows',
  async () => {
    const doc = await document(r),
      rows = chunks(doc, space);
    await stage(r, doc, rows);
    const targets = await r.source.query('SELECT * FROM kh_vector_collection');
    const snapshot = (await r.routes.snapshots([doc.id]))[0];
    const { Document } = load('documents/entities/document.entity.js');
    await r.source.transaction(async (manager) => {
      await r.heads.tombstone(manager, doc.id, 2);
      await manager.delete(Document, { id: doc.id });
    });
    await r.gateway.deleteDocument(doc.id, 'rag');
    for (const target of targets)
      assert.equal(
        (await (await r.catalog.collection(target)).read(snapshot)).length,
        0,
      );
    const empty = await document(r);
    assert.ok((await stage(r, empty, [])).activated);
    assert.deepEqual(
      await r.gateway.searchChunks({
        queryVector: [1, 0],
        topK: 5,
        allowedDocumentIds: [empty.id],
      }),
      [],
    );
  },
  { timeout: 30000 },
);
test(
  'minimum disaster recovery restores PG identities/permissions and complete ES sources, then rebuilds Milvus',
  async () => {
    const result = await require('./recovery-cases.cjs').recoveryCases(
      env,
      r,
      endpoints,
      space,
      admin,
    );
    assert.ok(
      result.postgresRestored &&
        result.permissionsPreserved &&
        result.milvusRebuiltWithoutModels,
    );
  },
  { timeout: 90000 },
);
