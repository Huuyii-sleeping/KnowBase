const assert = require('node:assert/strict');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');
const { probe } = require('./access-cases.cjs');
const { eventually } = require('./environment.cjs');

function register(ctx) {
  ctx.scenario(
    'content-update-withdraws-old-index-until-new-version-is-published',
    async () => {
      const first = fixture('revision');
      let doc = await publish(ctx, await upload(ctx, first));
      const second = {
        ...first,
        secret: 'NewFact-' + first.token,
        text: `GateSeed-${first.token} links GateTarget-${first.token}. NewFact-${first.token}: 947 units.`,
      };
      await ctx.actors.owner('PUT', '/documents/' + doc.id + '/content', {
        markdown: second.text,
      });
      await probe(ctx, doc, first, 'reader', false, false);
      doc = await publish(ctx, doc);
      await probe(ctx, doc, second, 'reader', true, true);
      const answer = await ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question: first.token + ' current-version', topK: 5 },
        201,
      );
      assert.ok(!JSON.stringify(answer).includes(first.secret));
      const trace = await ctx.env.trace(first.token + ' current-version');
      assert.ok(!trace.models.some((m) => m.prompt.includes(first.secret)));
      await remove(ctx, doc);
      return {
        oldVersionHiddenWhileDraft: true,
        newVersion: doc.version,
        oldFactAbsentFromPrompt: true,
        deletionCleanup: true,
      };
    },
  );

  ctx.scenario(
    'permission-tightening-hides-old-generations-and-republish-stays-private',
    async () => {
      const f = fixture('tighten');
      let doc = await publish(ctx, await upload(ctx, f));
      await probe(ctx, doc, f, 'reader', true, true);
      await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
        visibility: 'PRIVATE',
      });
      await probe(ctx, doc, f, 'reader', false, false);
      doc = await publish(ctx, doc);
      await probe(ctx, doc, f, 'reader', false, false);
      await probe(ctx, doc, f, 'owner', true, true);
      await remove(ctx, doc);
      return {
        withdrawalByMetadataRevision: true,
        privateAfterRepublish: true,
        deletionCleanup: true,
      };
    },
  );

  ctx.scenario(
    'obsolete-index-completion-cannot-replace-revised-private-generation',
    async () => {
      const f = fixture('late-index');
      const doc = await upload(ctx, f);
      await ctx.env.arm('late-old-rag', 'activate.rag.before', 'pause', {
        documentId: doc.id,
      });
      await ctx.actors.owner(
        'POST',
        '/documents/' + doc.id + '/submit-review',
        {},
        201,
      );
      await ctx.actors.admin(
        'POST',
        '/documents/' + doc.id + '/review',
        { approved: true },
        201,
      );
      await ctx.env.paused('late-old-rag');
      const staged = await ctx.env.elastic.search({
        index: 'acceptance_chunks',
        query: { term: { document_id: doc.id } },
      });
      const oldGeneration = staged.hits.hits[0]._source.generation_id;
      assert.ok(oldGeneration);
      try {
        await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
          visibility: 'PRIVATE',
        });
        const route = '/documents/' + doc.id;
        await ctx.actors.owner('POST', route + '/submit-review', {}, 201);
        await ctx.actors.admin(
          'POST',
          route + '/review',
          { approved: true },
          201,
        );
      } finally {
        await ctx.env.release('late-old-rag');
      }
      const current = await ctx.actors.owner('GET', '/documents/' + doc.id);
      await ctx.env.published(doc.id, current.version);
      const [head] = await ctx.env.source.query(
        "SELECT * FROM kh_index_head WHERE document_id=$1 AND pipeline='rag'",
        [doc.id],
      );
      assert.notEqual(head.generation, oldGeneration);
      await eventually(
        async () =>
          (
            await ctx.env.elastic.count({
              index: 'acceptance_chunks',
              query: { term: { generation_id: oldGeneration } },
            })
          ).count === 0,
        'obsolete staged generation discarded',
      );
      await probe(ctx, current, f, 'reader', false, false);
      await probe(ctx, current, f, 'owner', true, true);
      await remove(ctx, current);
      return {
        oldGenerationDiscarded: true,
        currentVersion: current.version,
        unauthorizedReaderDenied: true,
        deletionCleanup: true,
      };
    },
  );
}
module.exports = { register };
