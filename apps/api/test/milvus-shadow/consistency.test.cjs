const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { ShadowTestEnvironment, root } = require('./environment.cjs');
const {
  openShadow,
  shadow,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  compareQuery,
} = require('../../../../tools/modernization/shadow-compare.cjs');
const { hashText, shadowKey } = shadow('shadow-contract');
const env = new ShadowTestEnvironment();
const snapshot = {
  documentId: randomUUID(),
  version: 1,
  contentId: randomUUID(),
  generation: randomUUID(),
};
const userId = randomUUID(),
  outsider = randomUUID(),
  admin = randomUUID();
let runtime, config;
const chunks = [
  [1, 0],
  [0, 1],
  [-1, 0],
].map((embedding, i) => ({
  ...snapshot,
  logicalChunkId: `${snapshot.documentId}:v1:c${i}`,
  physicalId: `${snapshot.documentId}:v1:c${i}:${snapshot.generation}`,
  chunkIndex: i,
  content: `known vector ${i}`,
  contentHash: hashText(`known vector ${i}`),
  embedding,
  embeddingSpaceId: hashText('m1-known-vector-fixture'),
}));
const { seedDocument: seed, seedChunks } = require('./fixtures.cjs');
const seedDocument = (r, snapshot, visibility) =>
  seed(r, snapshot, userId, visibility);
before(
  async () => {
    const endpoints = await env.start();
    config = {
      ...endpoints,
      runId: randomUUID(),
      dimensions: 2,
      spaceId: chunks[0].embeddingSpaceId,
      userId,
      documentIds: [snapshot.documentId],
      esIndex: 'm1_known',
    };
    runtime = await openShadow(config);
    await runtime.target.initialize();
    for (const [id, role, team] of [
      [userId, 'MEMBER', 'A'],
      [outsider, 'MEMBER', 'B'],
      [admin, 'ADMIN', null],
    ])
      await runtime.source.query(
        `INSERT INTO kh_user(id,username,display_name,password_hash,role,team) VALUES($1::uuid,$1::text,'M1 user','unused',$2,$3)`,
        [id, role, team],
      );
    await seedChunks(runtime, chunks);
  },
  { timeout: 180000 },
);
after(
  async () => {
    await runtime?.close();
    await env.close();
  },
  { timeout: 120000 },
);
beforeEach(async () => {
  await runtime.source.query(
    "UPDATE kh_user SET active=true,team=CASE WHEN id=$1 THEN 'A' ELSE team END WHERE id=ANY($2::uuid[])",
    [userId, [userId, outsider, admin]],
  );
  await seedDocument(runtime, snapshot);
  await seedChunks(runtime, chunks);
});
test(
  'real ES and Milvus agree on same, orthogonal, opposite cosine and stable identity',
  async () => {
    const head = await runtime.source.query(
      'SELECT * FROM kh_index_head WHERE document_id=$1',
      [snapshot.documentId],
    );
    assert.equal(
      await runtime.backfill.backfill(config.runId, runtime.user, snapshot),
      'ready',
    );
    const result = await compareQuery(runtime, [1, 0], 3);
    assert.deepEqual(
      result.milvus.map((h) => h.physicalId),
      result.elasticsearch.map((h) => h.physicalId),
    );
    const exact = await runtime.es.search({
      index: config.esIndex,
      size: 3,
      query: {
        script_score: {
          query: { match_all: {} },
          script: {
            source: "(1 + cosineSimilarity(params.vector, 'embedding')) / 2",
            params: { vector: [1, 0] },
          },
        },
      },
    });
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(result.milvus[i].score - [1, 0.5, 0][i]) < 0.00001);
      assert.ok(
        Math.abs(result.milvus[i].score - exact.hits.hits[i]._score) < 0.00001,
      );
    }
    assert.deepEqual(
      await runtime.source.query(
        'SELECT * FROM kh_index_head WHERE document_id=$1',
        [snapshot.documentId],
      ),
      head,
    );
    assert.equal((await runtime.exporter.capture(snapshot)).length, 3);
  },
  { timeout: 30000 },
);
test(
  'backfill is idempotent and a fresh process resumes persisted ready state',
  async () => {
    await runtime.backfill.backfill(config.runId, runtime.user, snapshot);
    await runtime.backfill.backfill(config.runId, runtime.user, snapshot);
    assert.equal((await runtime.target.read(snapshot)).length, 3);
    const script = `const {openShadow}=require('./tools/modernization/shadow-runtime.cjs');(async()=>{const r=await openShadow(JSON.parse(process.env.M1_CONFIG));try{await r.target.initialize();const hits=await r.query.search(r.config.runId,r.user,[1,0],3);if(hits.length!==3)throw Error('resume');console.log('resumed')}finally{await r.close()}})().catch(()=>process.exit(1));`;
    const out = await promisify(execFile)(process.execPath, ['-e', script], {
      cwd: root,
      timeout: 30000,
      env: { ...process.env, M1_CONFIG: JSON.stringify(config) },
    });
    assert.match(out.stdout, /resumed/);
  },
  { timeout: 45000 },
);
for (const mode of [
  'update',
  'rebuild',
  'tombstone',
  'delete',
  'revoke',
  'disabled',
  'team',
])
  test(
    `residual Milvus rows cannot escape ${mode} scope`,
    async () => {
      await runtime.backfill.backfill(config.runId, runtime.user, snapshot);
      let actor = runtime.user;
      if (mode === 'update')
        await runtime.source.query(
          'UPDATE kh_document SET version=2,content_id=$2 WHERE id=$1',
          [snapshot.documentId, randomUUID()],
        );
      if (mode === 'rebuild')
        await runtime.source.query(
          'UPDATE kh_index_head SET generation=$2 WHERE document_id=$1',
          [snapshot.documentId, randomUUID()],
        );
      if (mode === 'tombstone')
        await runtime.source.query(
          'UPDATE kh_index_head SET deleted=true,generation=NULL WHERE document_id=$1',
          [snapshot.documentId],
        );
      if (mode === 'delete')
        await runtime.source.query('DELETE FROM kh_document WHERE id=$1', [
          snapshot.documentId,
        ]);
      if (mode === 'revoke') {
        await runtime.source.query(
          'UPDATE kh_document SET permissions=$2 WHERE id=$1',
          [snapshot.documentId, JSON.stringify({ visibility: 'PRIVATE' })],
        );
        actor = { id: outsider };
      }
      if (mode === 'disabled')
        await runtime.source.query(
          'UPDATE kh_user SET active=false WHERE id=$1',
          [userId],
        );
      if (mode === 'team') {
        await runtime.source.query(
          'UPDATE kh_document SET permissions=$2 WHERE id=$1',
          [snapshot.documentId, JSON.stringify({ visibility: 'TEAM' })],
        );
        await runtime.source.query("UPDATE kh_user SET team='B' WHERE id=$1", [
          userId,
        ]);
        actor = { id: outsider };
      }
      assert.equal(
        (await runtime.target.read(snapshot)).length,
        3,
        'stale rows deliberately remain',
      );
      assert.deepEqual(
        await runtime.query.search(config.runId, actor, [1, 0], 3),
        [],
      );
    },
    { timeout: 30000 },
  );
test(
  'real permission checks allow same-team and admin, reject stale caller privileges',
  async () => {
    await seedDocument(runtime, snapshot, 'TEAM');
    await runtime.backfill.backfill(config.runId, runtime.user, snapshot);
    assert.equal(
      (await runtime.query.search(config.runId, { id: userId }, [1, 0], 3))
        .length,
      3,
    );
    assert.equal(
      (await runtime.query.search(config.runId, { id: admin }, [1, 0], 3))
        .length,
      3,
    );
    assert.equal(
      (
        await runtime.query.search(
          config.runId,
          { id: outsider, role: 'ADMIN', team: 'A' },
          [1, 0],
          3,
        )
      ).length,
      0,
    );
  },
  { timeout: 30000 },
);
test(
  'revocation during Milvus search is removed by final recheck',
  async () => {
    await runtime.backfill.backfill(config.runId, runtime.user, snapshot);
    const original = runtime.target.search.bind(runtime.target);
    runtime.target.search = async (...args) => {
      const hits = await original(...args);
      await runtime.source.query(
        'UPDATE kh_user SET active=false WHERE id=$1',
        [userId],
      );
      return hits;
    };
    try {
      assert.deepEqual(
        await runtime.query.search(config.runId, runtime.user, [1, 0], 3),
        [],
      );
    } finally {
      runtime.target.search = original;
    }
  },
  { timeout: 30000 },
);
for (const mode of ['partial', 'readback', 'manifest', 'cleanup'])
  test(
    `real rows compensated after ${mode} failure`,
    async () => {
      const originals = {
        upsert: runtime.target.upsert.bind(runtime.target),
        read: runtime.target.read.bind(runtime.target),
        remove: runtime.target.remove.bind(runtime.target),
        put: runtime.manifests.put.bind(runtime.manifests),
      };
      if (mode === 'partial' || mode === 'cleanup')
        runtime.target.upsert = async (rows) => {
          await originals.upsert(rows.slice(0, 1));
          throw Error('injected partial');
        };
      if (mode === 'readback') runtime.target.read = async () => [];
      if (mode === 'manifest')
        runtime.manifests.put = async (...args) => {
          if (args[4] === 'ready') throw Error('injected ready persistence');
          return originals.put(...args);
        };
      if (mode === 'cleanup')
        runtime.target.remove = async () => {
          throw Error('injected cleanup failure');
        };
      try {
        await assert.rejects(
          runtime.backfill.backfill(config.runId, runtime.user, snapshot),
        );
        assert.equal(
          (await originals.read(snapshot)).length,
          mode === 'cleanup' ? 1 : 0,
        );
        const rows = await runtime.source.query(
          'SELECT state FROM kh_vector_shadow WHERE run_id=$1',
          [config.runId],
        );
        assert.equal(
          rows[0].state,
          mode === 'cleanup' ? 'cleanup_failed' : 'failed',
        );
        assert.deepEqual(
          await runtime.query.search(config.runId, runtime.user, [1, 0], 3),
          [],
        );
      } finally {
        Object.assign(runtime.target, {
          upsert: originals.upsert,
          read: originals.read,
          remove: originals.remove,
        });
        runtime.manifests.put = originals.put;
      }
      assert.equal(
        await runtime.backfill.backfill(config.runId, runtime.user, snapshot),
        'ready',
      );
    },
    { timeout: 30000 },
  );
test(
  'changed source during export or after write cannot become ready',
  async () => {
    for (const method of ['capture', 'upsert']) {
      const owner = method === 'capture' ? runtime.exporter : runtime.target,
        original = owner[method].bind(owner);
      owner[method] = async (...args) => {
        const result = await original(...args);
        await runtime.source.query(
          'UPDATE kh_index_head SET generation=$2 WHERE document_id=$1',
          [snapshot.documentId, randomUUID()],
        );
        return result;
      };
      try {
        assert.equal(
          await runtime.backfill.backfill(config.runId, runtime.user, snapshot),
          'stale',
        );
        assert.equal((await runtime.target.read(snapshot)).length, 0);
      } finally {
        owner[method] = original;
        await seedDocument(runtime, snapshot);
      }
    }
  },
  { timeout: 30000 },
);
test(
  'new generation replaces old shadow rows without touching official head',
  async () => {
    await runtime.backfill.backfill(config.runId, runtime.user, snapshot);
    const next = {
      ...snapshot,
      version: 2,
      contentId: randomUUID(),
      generation: randomUUID(),
    };
    await seedDocument(runtime, next);
    const rows = chunks.map((c) => ({
      ...c,
      ...next,
      logicalChunkId: `${next.documentId}:v2:c${c.chunkIndex}`,
      physicalId: `${next.documentId}:v2:c${c.chunkIndex}:${next.generation}`,
    }));
    await seedChunks(runtime, rows);
    await runtime.backfill.backfill(config.runId, runtime.user, next);
    assert.equal((await runtime.target.read(snapshot)).length, 0);
    assert.equal((await runtime.target.read(next)).length, 3);
    assert.equal(
      (
        await runtime.source.query(
          'SELECT generation FROM kh_index_head WHERE document_id=$1',
          [next.documentId],
        )
      )[0].generation,
      next.generation,
    );
  },
  { timeout: 30000 },
);
test(
  'maintained CLI executes real backfill and comparison with a private report',
  async () => {
    const fs = require('node:fs/promises'),
      path = require('node:path'),
      os = require('node:os');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'm1-cli-'));
    try {
      const input = path.join(dir, 'config.json'),
        output = path.join(dir, 'report.json');
      await fs.writeFile(
        input,
        JSON.stringify({
          ...config,
          queries: [
            { id: 'known', vector: [1, 0], spaceId: config.spaceId, topK: 3 },
          ],
        }),
      );
      await promisify(execFile)(
        process.execPath,
        ['tools/modernization/run-m1.cjs', input, output, '--execute'],
        { cwd: root, timeout: 30000 },
      );
      const report = JSON.parse(await fs.readFile(output, 'utf8'));
      assert.equal(report.error, undefined);
      assert.equal(report.documents[0].state, 'ready');
      assert.equal(report.comparisons[0].shared.length, 3);
      assert.ok(!JSON.stringify(report).includes('postgresql://'));
      assert.equal((await fs.stat(output)).mode & 0o777, 0o600);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
  { timeout: 45000 },
);
test(
  'actual SDK enforces deadline against unavailable service',
  async () => {
    const { MilvusShadowStore } = shadow('milvus-shadow.store');
    const store = MilvusShadowStore.connect(
      '127.0.0.1:1',
      runtime.target.collection,
      2,
      config.spaceId,
    );
    const start = Date.now();
    try {
      await assert.rejects(store.initialize());
      assert.ok(Date.now() - start < 15000);
    } finally {
      await store.close();
    }
  },
  { timeout: 20000 },
);
test('Attu runs only in isolated inspect profile and HTTP UI responds', async () => {
  const response = await fetch(
    `http://127.0.0.1:${await env.port('attu', 3000)}`,
    { signal: AbortSignal.timeout(5000) },
  );
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Attu/i);
});
test(
  'frozen 40 documents / 32 real local embeddings produce paired retrieval report',
  async () => {
    await require('./compare-corpus.cjs').compareCorpus(config);
  },
  { timeout: 180000 },
);
