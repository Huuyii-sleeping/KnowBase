const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');
const { eventually } = require('./environment.cjs');
const { readFile } = require('node:fs/promises');
const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
function register(ctx) {
  ctx.scenario(
    'M5-old-index-rebuild-and-context-load-at-production-chunk-parameters',
    async () => {
      const text = await readFile(
        'benchmarks/parent-context-production-v1/sources/01-README.md',
        'utf8',
      );
      const doc = await publish(
        ctx,
        await upload(ctx, { ...fixture('m5-rebuild'), text }),
      );
      const query = {
        index: 'acceptance_chunks',
        size: 100,
        query: { term: { document_id: doc.id } },
        sort: [{ chunk_index: 'asc' }],
      };
      const before = (await ctx.env.elastic.search(query)).hits.hits;
      const bodyDigest = digest(
        before.map((h) => [
          h._source.chunk_index,
          h._source.content,
          h._source.embedding,
        ]),
      );
      const head = (
        await ctx.env.source.query(
          "SELECT generation FROM kh_index_head WHERE document_id=$1 AND pipeline='rag'",
          [doc.id],
        )
      )[0].generation;
      // Simulate an old generation with no new optional metadata; content/vectors remain intact.
      await ctx.env.elastic.updateByQuery({
        index: 'acceptance_chunks',
        refresh: true,
        query: { term: { document_id: doc.id } },
        script: {
          source: 'ctx._source.ingestion.remove("parentSection")',
          lang: 'painless',
        },
      });
      const candidates = (rows) =>
        rows
          .filter(
            (h) => h._source.ingestion?.headingPath?.at(-1) === '启动 API',
          )
          .slice(0, 5)
          .map((h) => {
            const s = h._source;
            return {
              documentId: doc.id,
              documentVersion: doc.version,
              chunkId: h._id,
              chunkIndex: s.chunk_index,
              sourceReference: {
                version: doc.version,
                contentId: doc.contentId,
                generation: s.generation_id,
                chunkIndex: s.chunk_index,
              },
              title: doc.title,
              content: s.content,
              category: null,
              team: 'quality',
              tags: [],
              sources: ['semantic'],
              score: 1,
              rerankScore: 1,
              keywordScore: null,
              semanticScore: 1,
            };
          });
      const question = 'API需要哪个Node版本，启动命令和访问地址是什么？';
      const probe = (items, fields = {}) =>
        ctx.env.command('parent-context-probe', {
          userId: ctx.users.reader,
          question,
          items,
          count: 1,
          concurrency: 1,
          variant: 'expanded',
          ...fields,
        });
      const old = await probe(candidates(before));
      assert.equal(old[0].expansion.added, 0);
      const stats = await ctx.env.command('stats');
      const contentRecords = await ctx.env.db
        .collection('document_content')
        .find({ documentId: doc.id })
        .toArray();
      const upgrade = await ctx.actors.admin(
        'POST',
        '/index-upgrades',
        { documentIds: [doc.id], intervalMs: 100 },
        201,
      );
      await ctx.actors.admin(
        'POST',
        `/index-upgrades/${upgrade.plan.id}/start`,
        {},
        202,
      );
      let completed;
      await eventually(
        async () => {
          completed = await ctx.actors.admin(
            'GET',
            '/index-upgrades/' + upgrade.plan.id,
          );
          return (
            completed.plan.state === 'completed' &&
            completed.activeDocuments === 1
          );
        },
        'all normal upgrade pipelines activated',
        60000,
      );
      const [now] = await ctx.env.source.query(
        "SELECT generation FROM kh_index_head WHERE document_id=$1 AND pipeline='rag'",
        [doc.id],
      );
      assert.notEqual(now.generation, head);
      const all = (await ctx.env.elastic.search(query)).hits.hits.filter(
        (h) => h._source.generation_id === now.generation,
      );
      assert.equal(
        digest(
          all.map((h) => [
            h._source.chunk_index,
            h._source.content,
            h._source.embedding,
          ]),
        ),
        bodyDigest,
      );
      assert.ok(all.every((h) => h._source.ingestion.parentSection));
      assert.deepEqual(
        await ctx.env.db
          .collection('document_content')
          .find({ documentId: doc.id })
          .toArray(),
        contentRecords,
      );
      const after = await ctx.env.command('stats');
      assert.equal(
        after.modelCounters.embeddedTexts,
        stats.modelCounters.embeddedTexts,
        'reuse cached vectors',
      );
      const items = candidates(all);
      const load = [];
      for (const concurrency of [1, 4, 8])
        for (const round of [1, 2, 3]) {
          for (const variant of round % 2
            ? ['child', 'expanded']
            : ['expanded', 'child']) {
            const rows = await probe(items, {
              count: 24,
              concurrency,
              variant,
            });
            for (const row of rows) {
              assert.ok(row.repairedBytes <= 26000 && row.count <= 10);
              assert.deepEqual(
                row.ids.slice(0, items.length),
                items.map((x) => x.chunkId),
              );
              if (variant === 'expanded') assert.equal(row.expansion.failed, 0);
            }
            load.push({ round, concurrency, variant, rows });
          }
        }
      await remove(ctx, doc);
      return {
        oldChildOnly: true,
        newGenerationActivated: true,
        persistedParentMetadata: true,
        vectorsAndBodiesUnchanged: true,
        reparsed: false,
        embeddingProviderNewTexts: 0,
        upgradePipelines: completed.tasks,
        load,
        modelCalls: 0,
        cleanup: true,
      };
    },
  );
}
module.exports = { register };
