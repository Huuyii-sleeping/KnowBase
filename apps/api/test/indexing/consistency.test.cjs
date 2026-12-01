const assert = require('node:assert/strict');
const { before, after, beforeEach, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { ConfigService } = require('@nestjs/config');
const { DeliveryTestEnvironment } = require('../delivery/environment.cjs');
const { load } = require('../delivery/runtime.cjs');
const { IndexGenerationStore } = load('indexing/index-generation.store.js');
const { GenerationRetentionStore } = load(
  'indexing/generation-retention.store.js',
);
const { IndexBuildService } = load('indexing/index-build.service.js');
const { IndexBuildProgressStore } = load(
  'indexing/index-build-progress.store.js',
);
const { VectorIndexService } = load(
  'pipeline/vector-index/vector-index.service.js',
);
const { GraphIndexService } = load('pipeline/kg/graph-index.service.js');
const { DocumentRevisionService } = load(
  'documents/document-revision.service.js',
);
const { DocumentPublishService } = load(
  'documents/document-publish.service.js',
);
const { DocumentWorkflowService } = load(
  'documents/document-workflow.service.js',
);
const { DocumentPipelinePublisher } = load(
  'documents/document-pipeline.publisher.js',
);
const { DocumentDeletionService } = load(
  'documents/document-deletion.service.js',
);
const { DocumentAccessService } = load(
  'authorization/document-access.service.js',
);
const { Document } = load('documents/entities/document.entity.js');

const env = new DeliveryTestEnvironment();
env.composeFiles.push('docker-compose.index-test.yml');
let heads, builds, progress, vector, graph, revisions, deletion, workflow;
const admin = { id: 'admin', role: 'ADMIN' };

before(
  async () => {
    await env.start();
    const esPort = (await env.compose('port', 'elasticsearch', '9200'))
      .split(':')
      .pop();
    const graphPort = (await env.compose('port', 'neo4j', '7687'))
      .split(':')
      .pop();
    const config = new ConfigService({
      ELASTICSEARCH_NODE: `http://127.0.0.1:${esPort}`,
      ELASTICSEARCH_DOCUMENT_INDEX: 'test_document',
      ELASTICSEARCH_CHUNK_INDEX: 'test_chunk',
      RAG_EMBEDDING_DIMENSIONS: 2,
      // Force separate requests so every RAG scenario exercises the refresh
      // barrier and a later failed batch after earlier writes have succeeded.
      ES_BULK_MAX_CHUNKS: 1,
      RAG_KEYWORD_ANALYZER:
        process.env.INDEX_TEST_KEYWORD_ANALYZER || 'standard',
      NEO4J_URI: `bolt://127.0.0.1:${graphPort}`,
      NEO4J_USER: 'neo4j',
      NEO4J_PASSWORD: 'index-test-password',
    });
    heads = new IndexGenerationStore(
      env.source,
      new GenerationRetentionStore(env.source),
    );
    progress = new IndexBuildProgressStore(env.source);
    builds = new IndexBuildService(heads, progress);
    vector = new VectorIndexService(config, heads);
    graph = new GraphIndexService(config, heads);
    const access = new DocumentAccessService(
      env.source.getRepository(Document),
    );
    const content = {
      findByContentId: async () => ({ markdown: '# Fixture' }),
    };
    const publisher = new DocumentPipelinePublisher(
      env.runtime().outbox,
      content,
    );
    revisions = new DocumentRevisionService(env.source, content, access);
    deletion = new DocumentDeletionService(
      env.source,
      access,
      heads,
      publisher,
    );
    workflow = new DocumentWorkflowService(
      env.source,
      new DocumentPublishService(env.source, publisher, access),
      access,
    );
  },
  { timeout: 120000 },
);

after(
  async () => {
    try {
      await vector?.onModuleDestroy();
      await graph?.onModuleDestroy();
    } finally {
      await env.close();
    }
  },
  { timeout: 120000 },
);

beforeEach(async () => {
  // Keep the infrastructure runtime alive; reset only this isolated database's state.
  await env.source.query(
    'TRUNCATE kh_index_build_progress, kh_index_generation_retention, kh_document_parse_task, kh_index_head, kh_document, kh_pipeline_outbox, kh_pipeline_receipt',
  );
});

async function document() {
  const id = randomUUID();
  await env.source.query(
    `INSERT INTO kh_document
    (id, title, file_name, mime_type, storage_key, content_id, uploader_id, status, parse_status)
    VALUES ($1, 'Original', 'fixture.md', 'text/markdown', $2, $3, 'admin', 'PUBLISHED', 'READY')`,
    [id, `original/${id}/fixture.md`, randomUUID()],
  );
  return heads.capture(id, 1);
}

function gate() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function stage(pipeline, document, generation, label) {
  if (pipeline === 'search') {
    await vector.indexDocument({
      id: document.id,
      generation,
      document: {
        id: document.id,
        title: label,
        content: label,
        status: 'PUBLISHED',
        version: document.version,
        updatedAt: new Date().toISOString(),
      },
    });
  } else if (pipeline === 'rag') {
    await vector.stageChunks(
      document.id,
      generation,
      [0, 1].map((index) => ({
        id: `${document.id}:v${document.version}:c${index}`,
        documentId: document.id,
        version: document.version,
        chunkIndex: index,
        content: label,
        embedding: [1, 0],
      })),
    );
  } else {
    const chunkId = `${document.id}:${generation}:c0`;
    const seed = `seed:${document.id}`,
      target = `target:${document.id}`;
    await graph.stageDocument(
      document.id,
      document.version,
      generation,
      [
        {
          id: chunkId,
          documentId: document.id,
          version: document.version,
          chunkIndex: 0,
          content: label,
        },
      ],
      [
        { key: seed, name: document.id, type: 'Seed' },
        { key: target, name: 'Target', type: 'Target' },
      ],
      [
        { chunkId, entityKey: seed },
        { chunkId, entityKey: target },
      ],
      [
        {
          key: `${generation}:rel`,
          sourceKey: seed,
          targetKey: target,
          type: label,
          chunkId,
        },
      ],
    );
  }
}

function discard(pipeline, id, generation) {
  return pipeline === 'kg'
    ? graph.discardGeneration(id, generation)
    : vector.discardGeneration(pipeline, generation);
}

async function visible(pipeline, id) {
  if (pipeline === 'search') {
    return (
      await vector.searchDocuments({
        page: 1,
        pageSize: 20,
        allowedDocumentIds: [id],
      })
    ).items.map((item) => item.title);
  }
  if (pipeline === 'rag') {
    const contents = (
      await vector.searchChunks({
        queryVector: [1, 0],
        topK: 10,
        allowedDocumentIds: [id],
      })
    ).map((item) => item.content);
    const lexical = await vector.searchKeywordChunks({
      query: 'Original New Obsolete Incomplete Resurrected Replacement Staged',
      topK: 10,
      allowedDocumentIds: [id],
    });
    assert.deepEqual(
      lexical.map((item) => item.content).sort(),
      [...contents].sort(),
      'keyword chunks must obey the same publication, deletion and generation visibility as vectors',
    );
    return contents;
  }
  return (
    await graph.searchRelated({
      query: id,
      allowedDocumentIds: [id],
      maxHops: 2,
      limit: 20,
    })
  ).flatMap((item) =>
    item.relations.map((relation) => {
      assert.equal(relation.documentId, id);
      assert.ok(
        Number.isSafeInteger(relation.documentVersion) &&
          relation.documentVersion > 0,
        'graph answer dependencies must carry their indexed revision without rebuilding old generations',
      );
      return relation.type;
    }),
  );
}

async function build(pipeline, document, label) {
  return builds.build(
    document,
    pipeline,
    (generation) => stage(pipeline, document, generation, label),
    (generation) => discard(pipeline, document.id, generation),
  );
}

for (const pipeline of ['search', 'rag', 'kg']) {
  test(
    `${pipeline}: a late old build cannot replace a newer published version`,
    { timeout: 30000 },
    async () => {
      const old = await document();
      assert.equal(await build(pipeline, old, 'Original'), true);
      const staged = gate(),
        release = gate();
      const late = builds.build(
        old,
        pipeline,
        async (generation) => {
          await stage(pipeline, old, generation, 'Obsolete');
          staged.resolve();
          await release.promise;
        },
        (generation) => discard(pipeline, old.id, generation),
      );
      try {
        await staged.promise;
        await revisions.updateMetadata(old.id, { title: 'New' }, admin);
        assert.deepEqual(
          await visible(pipeline, old.id),
          [],
          'draft revisions do not expose the previous published index',
        );
        await workflow.submitForReview(old.id, admin);
        await workflow.review(old.id, { approved: true }, admin);
        const current = await heads.capture(old.id, 2);
        assert.ok(current);
        assert.equal(await build(pipeline, current, 'New'), true);
      } finally {
        release.resolve();
      }
      assert.equal(await late, false);
      const results = await visible(pipeline, old.id);
      assert.ok(results.length > 0);
      assert.ok(results.every((value) => value === 'New'));
    },
  );

  test(
    `${pipeline}: staged or partially failed rebuilds never disturb the active batch`,
    { timeout: 30000 },
    async () => {
      const current = await document();
      await build(pipeline, current, 'Original');
      const started = gate(),
        release = gate();
      const failed = builds.build(
        current,
        pipeline,
        async (generation) => {
          await stage(pipeline, current, generation, 'Incomplete');
          started.resolve();
          await release.promise;
          throw new Error('injected build failure');
        },
        (generation) => discard(pipeline, current.id, generation),
      );
      const failure = assert.rejects(failed, /build failure/);
      try {
        await started.promise;
        assert.ok(
          (await visible(pipeline, current.id)).every(
            (value) => value === 'Original',
          ),
        );
      } finally {
        release.resolve();
      }
      await failure;
      const results = await visible(pipeline, current.id);
      assert.ok(results.length > 0);
      assert.ok(results.every((value) => value === 'Original'));
    },
  );

  test(
    `${pipeline}: a deleted document cannot be resurrected by a paused rebuild`,
    { timeout: 30000 },
    async () => {
      const current = await document();
      await build(pipeline, current, 'Original');
      const started = gate(),
        release = gate();
      const late = builds.build(
        current,
        pipeline,
        async (generation) => {
          started.resolve();
          await release.promise;
          await stage(pipeline, current, generation, 'Resurrected');
        },
        (generation) => discard(pipeline, current.id, generation),
      );
      try {
        await started.promise;
        await deletion.remove(current.id, admin);
        assert.equal(
          (
            await env.source.query(
              'SELECT * FROM kh_index_head WHERE document_id = $1 AND deleted',
              [current.id],
            )
          ).length,
          3,
        );
        assert.equal(
          (await env.source.query('SELECT * FROM kh_pipeline_outbox')).length,
          4,
        );
        await vector.deleteDocument(current.id, 'search');
        await vector.deleteDocument(current.id, 'rag');
        await graph.deleteDocument(current.id);
      } finally {
        release.resolve();
      }
      assert.equal(await late, false);
      assert.deepEqual(await visible(pipeline, current.id), []);
      assert.equal(await heads.capture(current.id, current.version), null);
    },
  );
}

test('deletion task insertion failure rolls back metadata deletion and all tombstones', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  const access = new DocumentAccessService(env.source.getRepository(Document));
  const failing = new DocumentDeletionService(env.source, access, heads, {
    deleteDocument: async (_document, manager) => {
      await env.runtime().outbox.enqueue(manager, 'document.search.delete', {
        documentId: current.id,
      });
      throw new Error('injected deletion outbox failure');
    },
  });
  await assert.rejects(failing.remove(current.id, admin), /outbox failure/);
  assert.ok(await heads.capture(current.id, 1));
  assert.equal(
    (await env.source.query('SELECT * FROM kh_index_head WHERE deleted'))
      .length,
    0,
  );
  assert.equal(
    (await env.source.query('SELECT * FROM kh_pipeline_outbox')).length,
    0,
  );
  assert.ok(
    (await visible('rag', current.id)).every((value) => value === 'Original'),
  );
});

test('a real Elasticsearch partial bulk failure cannot expose an incomplete vector batch', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  await assert.rejects(
    builds.build(
      current,
      'rag',
      (generation) =>
        vector.stageChunks(current.id, generation, [
          {
            id: `${current.id}:good`,
            documentId: current.id,
            version: 1,
            chunkIndex: 0,
            content: 'Incomplete',
            embedding: [1, 0],
          },
          {
            id: `${current.id}:bad`,
            documentId: current.id,
            version: 1,
            chunkIndex: 1,
            content: 'Invalid',
            embedding: [1, 0, 0],
          },
        ]),
      (generation) => vector.discardGeneration('rag', generation),
    ),
    /one or more chunks/,
  );
  const results = await visible('rag', current.id);
  assert.equal(results.length, 2);
  assert.ok(results.every((value) => value === 'Original'));
});

test('an empty complete vector batch replaces the visible head without exposing old chunks', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  assert.equal(
    await builds.build(
      current,
      'rag',
      (generation) => vector.stageChunks(current.id, generation, []),
      (generation) => vector.discardGeneration('rag', generation),
    ),
    true,
  );
  assert.deepEqual(await visible('rag', current.id), []);
});

test('concurrent metadata revisions serialize and preserve both changes with distinct revisions', async () => {
  const current = await document();
  await Promise.all([
    revisions.updateMetadata(current.id, { title: 'New title' }, admin),
    revisions.updateMetadata(current.id, { category: 'New category' }, admin),
  ]);
  const result = await env.source
    .getRepository(Document)
    .findOneBy({ id: current.id });
  assert.equal(result.version, 3);
  assert.equal(result.title, 'New title');
  assert.equal(result.category, 'New category');
  assert.equal(result.status, 'DRAFT');
});

test('retired generations receive a grace period and collection preserves current and staged data', async () => {
  const current = await document();
  const registry = new GenerationRetentionStore(env.source);
  await build('rag', current, 'Original');
  const [original] = await heads.active('rag', [current.id]);
  const staging = randomUUID();
  await stage('rag', current, staging, 'Staged');
  await build('rag', current, 'Replacement');
  const [active] = await heads.active('rag', [current.id]);
  assert.deepEqual(await registry.candidates(86400000), []);
  await env.source.query(
    "UPDATE kh_index_generation_retention SET retired_at=clock_timestamp()-INTERVAL '2 days' WHERE generation=$1",
    [original],
  );
  const candidates = await registry.candidates(86400000);
  assert.deepEqual(
    candidates.map((item) => item.generation),
    [original],
  );
  await assert.rejects(
    registry.collect(original, async () => {
      throw new Error('cleanup offline');
    }),
    /offline/,
  );
  assert.equal((await registry.candidates(86400000)).length, 1);
  await registry.collect(original, () =>
    vector.discardGeneration('rag', original),
  );
  assert.deepEqual(await registry.candidates(86400000), []);
  assert.deepEqual(await heads.active('rag', [current.id]), [active]);
  assert.ok(
    (await visible('rag', current.id)).every((text) => text === 'Replacement'),
  );
  const remaining = await vector['client'].search({
    index: 'test_chunk',
    query: { term: { generation_id: staging } },
  });
  assert.equal(remaining.hits.hits.length, 2);
  let touched = false;
  await registry.collect(active, async () => {
    touched = true;
  });
  assert.equal(touched, false);
});

test('build progress is monotonic, isolated per attempt and immutable after completion', async () => {
  const current = await document();
  const first = randomUUID(),
    second = randomUUID();
  await progress.start(current, 'rag', first);
  await progress.start(current, 'rag', second);
  await Promise.all([
    progress.report(first, 'embedding', 4, 6),
    progress.report(first, 'embedding', 2, 6),
  ]);
  await progress.report(first, 'chunk');
  const rows = () =>
    env.source.query(
      'SELECT * FROM kh_index_build_progress WHERE generation=$1',
      [first],
    );
  let [row] = await rows();
  assert.equal(row.stage, 'embedding');
  assert.equal(row.completed, 4);
  assert.equal(row.total, 6);
  assert.equal((await progress.latest(current.id))[0].generation, second);
  await progress.report(first, 'index_write', 0, 6);
  await progress.finish(first, 'failed');
  await progress.report(first, 'complete', 6, 6);
  await progress.finish(first, 'succeeded');
  [row] = await rows();
  assert.equal(row.state, 'failed');
  assert.equal(row.stage, 'index_write');
  assert.equal(row.completed, 0);
  assert.ok(row.finished_at);
  assert.equal((await progress.latest(current.id))[0].state, 'running');
  await progress.finish(second, 'succeeded');
  assert.equal((await progress.latest(current.id))[0].stage, 'complete');
});

test('obsolete snapshots cannot create attempts and deleting a document removes all progress', async () => {
  const current = await document();
  const generation = randomUUID();
  await progress.start({ ...current, version: 99 }, 'rag', randomUUID());
  assert.deepEqual(await progress.latest(current.id), []);
  await progress.start(
    { ...current, contentId: randomUUID() },
    'rag',
    randomUUID(),
  );
  assert.deepEqual(await progress.latest(current.id), []);
  await progress.start(current, 'rag', generation);
  await env.source.query('DELETE FROM kh_document WHERE id=$1', [current.id]);
  await progress.report(generation, 'embedding', 1, 2);
  await progress.finish(generation, 'failed');
  await progress.start(current, 'rag', randomUUID());
  assert.deepEqual(await progress.latest(current.id), []);
});

test('pruning removes only old obsolete status history and preserves latest attempts and index heads', async () => {
  const current = await document();
  await build('rag', current, 'Original');
  const headsBefore = await heads.active('rag', [current.id]);
  const old = (await progress.latest(current.id))[0].generation;
  const latest = randomUUID(),
    otherPipeline = randomUUID();
  await progress.start(current, 'rag', latest);
  await progress.start(current, 'kg', otherPipeline);
  await env.source.query(
    "UPDATE kh_index_build_progress SET updated_at=clock_timestamp()-INTERVAL '31 days'",
  );
  await progress.prune();
  const rows = await env.source.query(
    'SELECT generation FROM kh_index_build_progress WHERE document_id=$1',
    [current.id],
  );
  assert.deepEqual(
    rows.map((r) => r.generation).sort(),
    [latest, otherPipeline].sort(),
  );
  assert.ok(!rows.some((r) => r.generation === old));
  assert.deepEqual(await heads.active('rag', [current.id]), headsBefore);
  assert.ok(
    (await visible('rag', current.id)).every((text) => text === 'Original'),
  );
});

test('real build attempts record pre-write failure and uncertain activation without discarding possible active data', async () => {
  const current = await document();
  await assert.rejects(
    builds.build(
      current,
      'rag',
      async (_generation, report) => {
        await report('embedding', 2, 6);
        throw new Error('model unavailable');
      },
      async () => {},
    ),
    /model unavailable/,
  );
  assert.equal((await progress.latest(current.id))[0].state, 'failed');
  assert.equal((await progress.latest(current.id))[0].completed, 2);
  const uncertain = new IndexBuildService(
    {
      activate: async () => {
        throw new Error('COMMIT outcome unknown');
      },
    },
    progress,
  );
  let discarded = false;
  await assert.rejects(
    uncertain.build(
      current,
      'rag',
      async () => {},
      async () => {
        discarded = true;
      },
    ),
    /COMMIT outcome/,
  );
  assert.equal(discarded, false);
  assert.equal(
    (await progress.latest(current.id))[0].state,
    'activation_unknown',
  );
});
test('keyword chunks restrict results to allowed documents and return no hits for unmatched terms', async () => {
  const allowed = await document(),
    hidden = await document();
  await build('rag', allowed, 'AccessWord');
  await build('rag', hidden, 'AccessWord');
  const input = { query: 'AccessWord', topK: 10 };
  const results = await vector.searchKeywordChunks({
    ...input,
    allowedDocumentIds: [allowed.id],
  });
  assert.equal(results.length, 2);
  assert.ok(
    results.every(
      (item) => item.documentId === allowed.id && item.content === 'AccessWord',
    ),
  );
  assert.deepEqual(
    await vector.searchKeywordChunks({ ...input, allowedDocumentIds: [] }),
    [],
  );
  assert.deepEqual(
    await vector.searchKeywordChunks({ ...input, query: 'zzznomatchzzz' }),
    [],
  );
});

test('authorized revisions bind each document/version pair before search counts and graph reads', async () => {
  const first = await document();
  const originalSecond = await document();
  // Deliberately prepare different current revisions to detect a cross-product
  // ID/version filter that would incorrectly authorize both documents.
  await env.source.query('UPDATE kh_document SET version=2 WHERE id=$1', [
    originalSecond.id,
  ]);
  const second = await heads.capture(originalSecond.id, 2);
  const ids = [first.id, second.id];
  const correct = [
    { documentId: first.id, version: 1 },
    { documentId: second.id, version: 2 },
  ];
  const swapped = [
    { documentId: first.id, version: 2 },
    { documentId: second.id, version: 1 },
  ];
  for (const pipeline of ['search', 'kg']) {
    await build(pipeline, first, 'AuthorizedFirst');
    await build(pipeline, second, 'AuthorizedSecond');
    const active = await heads.active(pipeline, ids);
    assert.equal(active.length, 2);
    assert.deepEqual(
      new Set(await heads.active(pipeline, ids, correct)),
      new Set(active),
    );
    assert.deepEqual(await heads.active(pipeline, ids, swapped), []);
    assert.deepEqual(await heads.active(pipeline, ids, []), []);
  }
  assert.deepEqual(
    await vector.searchDocuments({
      page: 2,
      pageSize: 1,
      allowedDocumentIds: ids,
      allowedDocumentScope: swapped,
    }),
    { items: [], total: 0, page: 2, pageSize: 1 },
  );
  assert.deepEqual(
    await graph.searchRelated({
      query: 'seed',
      maxHops: 2,
      limit: 10,
      allowedDocumentIds: ids,
      allowedDocumentScope: swapped,
    }),
    [],
  );
});

test('CJK recall requires a generation rebuild for old text and preserves visibility after migration', async () => {
  const { Client } = require('@elastic/elasticsearch');
  const esPort = (await env.compose('port', 'elasticsearch', '9200'))
    .split(':')
    .pop();
  const node = `http://127.0.0.1:${esPort}`;
  const client = new Client({ node });
  const index = `legacy_cjk_${randomUUID()}`;
  const cjk = new VectorIndexService(
    new ConfigService({
      ELASTICSEARCH_NODE: node,
      ELASTICSEARCH_CHUNK_INDEX: index,
      RAG_EMBEDDING_DIMENSIONS: 2,
      RAG_KEYWORD_ANALYZER: 'cjk',
    }),
    heads,
  );
  try {
    await client.indices.create({
      index,
      mappings: {
        properties: {
          generation_id: { type: 'keyword' },
          content: { type: 'text' },
          embedding: {
            type: 'dense_vector',
            dims: 2,
            index: true,
            similarity: 'cosine',
          },
        },
      },
    });
    const current = await document();
    const { DocumentQueryService } = load(
      'documents/document-query.service.js',
    );
    const repository = env.source.getRepository(Document);
    const metadata = new DocumentQueryService(
      repository,
      {},
      new DocumentAccessService(repository),
    );
    const outsider = { id: 'outsider', role: 'MEMBER' };
    await env.source.query(
      `UPDATE kh_document SET permissions='{"visibility":"PRIVATE"}'::jsonb WHERE id=$1`,
      [current.id],
    );
    assert.equal(
      (await metadata.findPublishedByIds([current.id, current.id], admin))
        .length,
      1,
    );
    assert.deepEqual(
      await metadata.findPublishedByIds([current.id], outsider),
      [],
    );
    await env.source.query(
      `UPDATE kh_document SET permissions='{"visibility":"PUBLIC"}'::jsonb WHERE id=$1`,
      [current.id],
    );
    assert.equal(
      (await metadata.findPublishedByIds([current.id], outsider)).length,
      1,
    );
    const legacy = randomUUID();
    await client.index({
      index,
      id: 'legacy',
      refresh: 'wait_for',
      document: {
        generation_id: legacy,
        document_id: current.id,
        document_version: 1,
        chunk_index: 0,
        content: '上传成功后使用 RabbitMQ 和 kh_chunk 建立索引',
        embedding: [1, 0],
      },
    });
    assert.equal(await heads.activate(current, 'rag', legacy), true);
    const input = {
      query: '上传成功',
      topK: 10,
      allowedDocumentIds: [current.id],
    };
    assert.deepEqual(
      await cjk.searchKeywordChunks(input),
      [],
      'adding a multi-field does not backfill existing indexed text',
    );
    const generation = randomUUID();
    await cjk.stageChunks(current.id, generation, [
      {
        id: `${current.id}:v1:c0`,
        documentId: current.id,
        version: 1,
        chunkIndex: 0,
        content: '上传成功后使用 RabbitMQ 和 kh_chunk 建立索引',
        embedding: [1, 0],
      },
    ]);
    assert.deepEqual(
      await cjk.searchKeywordChunks(input),
      [],
      'staged rebuilt chunks remain invisible',
    );
    assert.equal(await heads.activate(current, 'rag', generation), true);
    for (const query of ['上传成功', 'RabbitMQ', 'kh_chunk']) {
      const items = await cjk.searchKeywordChunks({ ...input, query });
      assert.equal(items.length, 1);
      assert.equal(items[0].documentId, current.id);
      assert.equal(items[0].version, 1);
    }
    assert.deepEqual(
      await cjk.searchKeywordChunks({ ...input, allowedDocumentIds: [] }),
      [],
    );
    assert.deepEqual(
      await cjk.searchKeywordChunks({
        ...input,
        allowedDocumentIds: [randomUUID()],
      }),
      [],
    );
    await revisions.updateMetadata(current.id, { title: 'Revised' }, admin);
    assert.deepEqual(
      await metadata.findPublishedByIds([current.id], admin),
      [],
    );
    assert.deepEqual(
      await cjk.searchKeywordChunks(input),
      [],
      'draft revision must hide even a matching rebuilt chunk',
    );
  } finally {
    await cjk.onModuleDestroy();
    await client.close();
  }
});

test('contextual recall indexes source context while returning original evidence only after activation', async () => {
  const esPort = (await env.compose('port', 'elasticsearch', '9200'))
    .split(':')
    .pop();
  const contextual = new VectorIndexService(
    new ConfigService({
      ELASTICSEARCH_NODE: `http://127.0.0.1:${esPort}`,
      ELASTICSEARCH_CHUNK_INDEX: `context_${randomUUID()}`,
      RAG_EMBEDDING_DIMENSIONS: 2,
      RAG_KEYWORD_ANALYZER: 'cjk',
      RAG_RETRIEVAL_CONTEXT: 'title-heading',
    }),
    heads,
  );
  try {
    const current = await document();
    const input = {
      query: '采购申请',
      topK: 10,
      allowedDocumentIds: [current.id],
    };
    const legacy = randomUUID();
    await contextual.stageChunks(current.id, legacy, [
      {
        id: `${current.id}:c0`,
        documentId: current.id,
        version: 1,
        chunkIndex: 0,
        content: '允许窗口为24分钟。',
        embedding: [1, 0],
      },
    ]);
    assert.equal(await heads.activate(current, 'rag', legacy), true);
    assert.deepEqual(await contextual.searchKeywordChunks(input), []);
    const generation = randomUUID();
    await contextual.stageChunks(current.id, generation, [
      {
        id: `${current.id}:c0`,
        documentId: current.id,
        version: 1,
        chunkIndex: 0,
        content: '允许窗口为24分钟。',
        retrievalText:
          '文档：采购申请规则\n章节：采购申请的撤回窗口\n\n允许窗口为24分钟。',
        embedding: [1, 0],
      },
    ]);
    assert.deepEqual(
      await contextual.searchKeywordChunks(input),
      [],
      'staged context cannot be queried',
    );
    assert.equal(await heads.activate(current, 'rag', generation), true);
    const matches = await contextual.searchKeywordChunks(input);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].content, '允许窗口为24分钟。');
    assert.equal('retrievalText' in matches[0], false);
    const vectors = await contextual.searchChunks({
      queryVector: [1, 0],
      topK: 5,
      allowedDocumentIds: [current.id],
    });
    assert.equal(vectors.length, 1);
    assert.equal(vectors[0].content, matches[0].content);
    assert.deepEqual(
      await contextual.searchKeywordChunks({
        ...input,
        allowedDocumentIds: [],
      }),
      [],
    );
    assert.deepEqual(
      await contextual.searchKeywordChunks({
        ...input,
        allowedDocumentIds: [randomUUID()],
      }),
      [],
    );
    await revisions.updateMetadata(current.id, { title: 'New' }, admin);
    assert.deepEqual(
      await contextual.searchKeywordChunks(input),
      [],
      'a draft revision hides enriched chunks too',
    );
  } finally {
    await contextual.onModuleDestroy();
  }
});

for (const [policy, slots] of [
  ['weighted', 2],
  ['body-reserve', 1],
  ['body-reserve', 2],
  ['body-reserve', 3],
]) {
  test(`${policy}/${slots}: body and context matches share active generations and document restrictions`, async () => {
    const esPort = (await env.compose('port', 'elasticsearch', '9200'))
      .split(':')
      .pop();
    const index = new VectorIndexService(
      new ConfigService({
        ELASTICSEARCH_NODE: `http://127.0.0.1:${esPort}`,
        ELASTICSEARCH_CHUNK_INDEX: `policy_${policy}_${randomUUID()}`,
        RAG_EMBEDDING_DIMENSIONS: 2,
        RAG_KEYWORD_ANALYZER: 'cjk',
        RAG_RETRIEVAL_CONTEXT: 'title-heading',
        RAG_KEYWORD_POLICY: policy,
        RAG_KEYWORD_BODY_SLOTS: String(slots),
      }),
      heads,
    );
    try {
      const bodyDoc = await document(),
        contextDoc = await document();
      for (const [doc, body, text] of [
        [
          bodyDoc,
          '退款办理必须先核对单据。',
          '文档：账务规则\n\n退款办理必须先核对单据。',
        ],
        [
          contextDoc,
          '允许窗口为24分钟。',
          '文档：退款办理规则\n章节：撤回窗口\n\n允许窗口为24分钟。',
        ],
      ]) {
        const generation = randomUUID();
        await index.stageChunks(doc.id, generation, [
          {
            id: `${doc.id}:c0`,
            documentId: doc.id,
            version: 1,
            chunkIndex: 0,
            content: body,
            retrievalText: text,
            embedding: [1, 0],
          },
        ]);
        assert.equal(await heads.activate(doc, 'rag', generation), true);
      }
      const query = { query: '退款办理', topK: 10 };
      const both = await index.searchKeywordChunks(query);
      assert.deepEqual(
        new Set(both.map((c) => c.documentId)),
        new Set([bodyDoc.id, contextDoc.id]),
      );
      assert.equal(
        both.find((c) => c.documentId === contextDoc.id).content,
        '允许窗口为24分钟。',
      );
      const bodyOnly = await index.searchKeywordChunks({
        ...query,
        allowedDocumentIds: [bodyDoc.id],
      });
      assert.equal(bodyOnly.length, 1);
      assert.equal(bodyOnly[0].documentId, bodyDoc.id);
      assert.deepEqual(
        await index.searchKeywordChunks({ ...query, allowedDocumentIds: [] }),
        [],
      );
      await revisions.updateMetadata(
        contextDoc.id,
        { title: 'Revised' },
        admin,
      );
      assert.deepEqual(
        (await index.searchKeywordChunks(query)).map((c) => c.documentId),
        [bodyDoc.id],
      );
      assert.deepEqual(
        await index.searchKeywordChunks({ ...query, query: 'zzznomatchzzz' }),
        [],
      );
    } finally {
      await index.onModuleDestroy();
    }
  });
}
