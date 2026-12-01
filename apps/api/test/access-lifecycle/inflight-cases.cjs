const assert = require('node:assert/strict');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');

function assertNoAnswer(response) {
  for (const field of ['answer', 'citations', 'contexts'])
    assert.ok(
      !Object.hasOwn(response, field),
      `Unexpected ${field} in error response`,
    );
}

function register(ctx) {
  ctx.scenario(
    'graph-supplement-cannot-add-new-private-facts-to-an-authorized-answer-snapshot',
    async () => {
      const f = fixture('answer-graph-scope');
      const doc = await publish(ctx, await upload(ctx, f));
      const question = 'GateSeed-' + f.token + ' 关系';
      await ctx.env.arm('graph-scope', 'scope.after', 'pause', {
        documentId: doc.id,
      });
      const pending = ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question, topK: 5 },
        409,
      );
      await ctx.env.paused('graph-scope');
      try {
        await ctx.actors.owner('PUT', '/documents/' + doc.id + '/content', {
          markdown: `GateSeed-${f.token} links GateTarget-private-${f.token}. NeverPublicFact: 947 units.`,
        });
        await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
          visibility: 'PRIVATE',
        });
        await publish(ctx, doc);
      } finally {
        await ctx.env.release('graph-scope');
      }
      const answer = await pending;
      const trace = await ctx.env.trace(question);
      assert.equal(answer.code, 'ANSWER_SOURCE_CHANGED');
      assert.ok(trace.graphResults.length > 0);
      assert.ok(
        trace.graphResults.every((result) => result.items.length === 0),
      );
      assert.deepEqual(trace.models, []);
      assertNoAnswer(answer);
      await remove(ctx, doc);
      return {
        graphReturnedPrivatePaths: 0,
        obsoleteAnswerStopped: true,
        modelCalls: 0,
        deletionCleanup: true,
      };
    },
  );
  for (const route of ['documents', 'graph'])
    ctx.scenario(
      'visible-ID-snapshot-cannot-authorize-new-private-revision-' + route,
      async () => {
        const f = fixture('id-race-' + route);
        const doc = await publish(ctx, await upload(ctx, f));
        const endpoint =
          route === 'documents'
            ? '/search/documents?keyword=' + f.token
            : '/graph/search?query=GateSeed-' + f.token + '&maxHops=2&limit=10';
        const original = await ctx.actors.reader('GET', endpoint);
        assert.ok(
          original.items.length > 0,
          'The public version must be searchable',
        );
        await ctx.env.arm('visible-' + route, 'visibility.after', 'pause', {
          documentId: doc.id,
        });
        const pending = ctx.actors.reader('GET', endpoint);
        await ctx.env.paused('visible-' + route);
        try {
          await ctx.actors.owner('PUT', '/documents/' + doc.id + '/content', {
            markdown: `GateSeed-${f.token} links GateTarget-private-${f.token}. NewPrivateFact: 947 units.`,
          });
          await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
            visibility: 'PRIVATE',
            title: f.token + ' new private title',
          });
          await publish(ctx, doc);
        } finally {
          await ctx.env.release('visible-' + route);
        }
        const result = await pending;
        assert.deepEqual(
          result.items,
          [],
          'An earlier visible ID must not authorize a never-visible private revision',
        );
        if (route === 'documents') assert.equal(result.total, 0);
        assert.deepEqual((await ctx.actors.reader('GET', endpoint)).items, []);
        const ownerResult = await ctx.actors.owner('GET', endpoint);
        assert.ok(
          JSON.stringify(ownerResult).includes(
            route === 'documents' ? 'NewPrivateFact' : 'GateTarget-private-',
          ),
        );
        await remove(ctx, doc);
        return {
          visibilitySnapshotBeforeRevision: true,
          unauthorizedNewRevisionReturned: false,
          deletionCleanup: true,
        };
      },
    );
  ctx.scenario(
    'both-recall-routes-recheck-permission-before-answer-context',
    async () => {
      const f = fixture('both-routes');
      const doc = await publish(ctx, await upload(ctx, f));
      for (const route of ['semantic', 'keyword'])
        await ctx.env.arm(
          'both-' + route,
          'vector.' + route + '.after',
          'pause',
          { documentId: doc.id },
        );
      const question = f.token + ' both-routes';
      const pending = ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question, topK: 5 },
        201,
      );
      await Promise.all(
        ['semantic', 'keyword'].map((r) => ctx.env.paused('both-' + r)),
      );
      try {
        await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
          visibility: 'PRIVATE',
        });
      } finally {
        for (const route of ['semantic', 'keyword'])
          await ctx.env.release('both-' + route);
      }
      const answer = await pending;
      assert.equal(answer.status, 'insufficient');
      const trace = await ctx.env.trace(question);
      assert.equal(trace.recalls.length, 2);
      assert.ok(
        trace.recalls.every(
          (r) =>
            r.rawCandidates.length > 0 && r.eligibleCandidates.length === 0,
        ),
      );
      assert.deepEqual(trace.models, []);
      assert.deepEqual(answer.contexts, []);
      assert.deepEqual(answer.citations, []);
      await remove(ctx, doc);
      return {
        staleRawRoutes: 2,
        eligibleContexts: 0,
        modelCalls: 0,
        deletionCleanup: true,
      };
    },
  );
  ctx.scenario(
    'permission-change-before-retrieval-never-reaches-model',
    async () => {
      const f = fixture('before-recall');
      const doc = await publish(ctx, await upload(ctx, f));
      const question = f.token + ' before-recall';
      await ctx.env.arm('before-recall', 'answer.retrieve.before', 'pause', {
        documentId: question,
      });
      const pending = ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question, topK: 5 },
        201,
      );
      await ctx.env.paused('before-recall');
      try {
        await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
          visibility: 'PRIVATE',
        });
      } finally {
        await ctx.env.release('before-recall');
      }
      const result = await pending;
      assert.equal(result.status, 'insufficient');
      assert.deepEqual(result.contexts, []);
      assert.deepEqual(result.citations, []);
      assert.deepEqual((await ctx.env.trace(question)).models, []);
      await remove(ctx, doc);
      return {
        modelCalls: 0,
        unauthorizedContext: false,
        deletionCleanup: true,
      };
    },
  );

  for (const change of ['permission', 'version', 'delete'])
    ctx.scenario(
      'metadata-recheck-drops-index-snapshot-after-' + change,
      async () => {
        const f = fixture('recheck-' + change);
        const doc = await publish(ctx, await upload(ctx, f));
        await ctx.env.arm('index-' + change, 'vector.semantic.after', 'pause', {
          documentId: doc.id,
        });
        const pending = ctx.actors.reader(
          'POST',
          '/search/semantic',
          { query: f.token, topK: 5 },
          201,
        );
        await ctx.env.paused('index-' + change);
        try {
          if (change === 'permission')
            await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
              visibility: 'PRIVATE',
            });
          else if (change === 'delete') await remove(ctx, doc);
          else {
            await ctx.actors.owner('PUT', '/documents/' + doc.id + '/content', {
              markdown: f.text + ' Revised.',
            });
            await publish(ctx, doc);
          }
        } finally {
          await ctx.env.release('index-' + change);
        }
        assert.deepEqual((await pending).items, []);
        if (change !== 'delete') await remove(ctx, doc);
        return {
          rawSnapshotPaused: true,
          staleResultsReturned: 0,
          deletionCleanup: true,
        };
      },
    );

  for (const change of ['permission', 'version', 'delete'])
    ctx.scenario('answer-stops-before-model-after-' + change, async () => {
      const f = fixture('snapshot-' + change);
      const doc = await publish(ctx, await upload(ctx, f));
      const question = f.token + ' snapshot';
      await ctx.env.arm('snapshot-' + change, 'answer.access.before', 'pause', {
        documentId: question,
      });
      const pending = ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question, topK: 5 },
        409,
      );
      await ctx.env.paused('snapshot-' + change);
      const secondFact = 'Replacement-' + f.token;
      try {
        if (change === 'permission')
          await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
            visibility: 'PRIVATE',
          });
        else if (change === 'delete') await remove(ctx, doc);
        else {
          await ctx.actors.owner('PUT', '/documents/' + doc.id + '/content', {
            markdown: `GateSeed-${f.token} links GateTarget-${f.token}. ${secondFact}: 947 units.`,
          });
          await publish(ctx, doc);
        }
      } finally {
        await ctx.env.release('snapshot-' + change);
      }
      const previous = await pending;
      assert.equal(previous.code, 'ANSWER_SOURCE_CHANGED');
      assertNoAnswer(previous);
      assert.deepEqual((await ctx.env.trace(question)).models, []);
      const nextQuestion = f.token + ' after-change';
      const next = await ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question: nextQuestion, topK: 5 },
        201,
      );
      if (change === 'version') {
        assert.equal(next.status, 'answered');
        assert.ok(next.answer.includes(secondFact));
        assert.ok(!JSON.stringify(next).includes(f.secret));
      } else {
        assert.equal(next.status, 'insufficient');
        assert.deepEqual(next.citations, []);
        assert.deepEqual(next.contexts, []);
        assert.equal((await ctx.env.trace(nextQuestion)).models.length, 0);
        await ctx.actors.reader(
          'GET',
          '/storage/object?key=' + encodeURIComponent(doc.storageKey),
          undefined,
          403,
        );
      }
      if (change !== 'delete') await remove(ctx, doc);
      return {
        obsoleteAnswerStopped: true,
        modelCallsBeforeRecheckFailure: 0,
        subsequentRequestRechecked: true,
        deletionCleanup: true,
      };
    });
}
module.exports = { register };
