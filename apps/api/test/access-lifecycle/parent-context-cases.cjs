const assert = require('node:assert/strict');
const { fixture, upload, publish, remove } = require('./fixtures.cjs');
function register(ctx) {
  ctx.scenario(
    'parent-context-preserves-child-identities-boundaries-and-current-generation',
    async () => {
      const f = fixture('parent-context');
      const first = `申请令牌 ${f.token}，办理需要用途说明。`;
      const extra = '附加证据：未成年人参加还须监护人确认书。';
      const text =
        `# ${f.token}\n\n## 申请\n\n${first}\n\n` +
        '日常登记仅记录场地编号，不构成审批条件。'.repeat(70) +
        `\n\n${extra}\n\n## 无关业务\n\nOtherSectionCanary：其他业务不得代答。`;
      const doc = await publish(ctx, await upload(ctx, { ...f, text }));
      const question = `申请令牌 ${f.token} 办理需要什么？`;
      const result = await ctx.actors.reader(
        'POST',
        '/rag/answer',
        { question, topK: 1 },
        201,
      );
      assert.equal(result.status, 'answered');
      const trace = await ctx.env.trace(question);
      const original = trace.recalls
        .flatMap((r) => r.items)
        .find((x) => x.content.includes(first));
      assert.ok(original, 'first child was actually retrieved');
      assert.equal(result.contexts[0].chunkId, original.chunkId);
      const sibling = result.contexts.find((c) => c.content.includes(extra));
      assert.ok(
        sibling,
        'missing sibling evidence reached the real HTTP answer context',
      );
      assert.notEqual(sibling.chunkId, result.contexts[0].chunkId);
      assert.equal(sibling.contextOrigin.kind, 'parent-neighbor');
      assert.equal(sibling.contextOrigin.anchorChunkId, original.chunkId);
      assert.ok(
        result.contexts.every((c) => !c.content.includes('OtherSectionCanary')),
      );
      const head = await ctx.env.source.query(
        "SELECT generation FROM kh_index_head WHERE document_id=$1 AND pipeline='rag'",
        [doc.id],
      );
      assert.ok(
        result.contexts.every((c) =>
          c.chunkId.endsWith(':' + head[0].generation),
        ),
      );
      // Source resolver must locate the supplementary child, never the anchor's range.
      const supplementary = trace.selected.find(
        (c) => c.chunkId === sibling.chunkId,
      );
      assert.ok(
        supplementary.sourceReference.chunkIndex !==
          trace.selected[0].sourceReference.chunkIndex,
      );
      const ref = supplementary.sourceReference;
      const params = new URLSearchParams(
        Object.entries(ref).map(([k, v]) => [k, String(v)]),
      );
      await ctx.actors.reader('GET', `/documents/${doc.id}/source?${params}`);
      await remove(ctx, doc);
      return {
        addedBlocks: result.contexts.length - 1,
        originalPreserved: true,
        independentSourceReference: true,
        chapterLeakage: false,
        generationBound: true,
        cleanup: true,
      };
    },
  );
  for (const change of ['permission', 'generation'])
    ctx.scenario(
      'parent-context-rechecks-' + change + '-after-real-index-read',
      async () => {
        const f = fixture('parent-race');
        const text =
          `# ${f.token}\n\n## 申请\n\n申请令牌 ${f.token}，需要用途说明。\n\n` +
          '登记备注不增加材料。'.repeat(120) +
          '\n\n还须监护人确认书。';
        const doc = await publish(ctx, await upload(ctx, { ...f, text }));
        const ruleId = 'parent-race-' + change;
        await ctx.env.arm(ruleId, 'answer.parent.after', 'pause', {
          documentId: doc.id,
        });
        const question = `申请令牌 ${f.token} 需要材料？`;
        const pending = ctx.actors.reader(
          'POST',
          '/rag/answer',
          { question, topK: 1 },
          409,
        );
        await ctx.env.paused('parent-race-' + change);
        try {
          if (change === 'permission')
            await ctx.actors.owner('PATCH', '/documents/' + doc.id, {
              visibility: 'PRIVATE',
            });
          else
            await ctx.env.source.query(
              "UPDATE kh_index_head SET generation=$2 WHERE document_id=$1 AND pipeline='rag'",
              [doc.id, require('node:crypto').randomUUID()],
            );
        } finally {
          await ctx.env.release('parent-race-' + change);
        }
        const response = await pending;
        assert.equal(response.code, 'ANSWER_SOURCE_CHANGED');
        assert.ok(
          !Object.hasOwn(response, 'contexts') &&
            !Object.hasOwn(response, 'answer'),
        );
        assert.deepEqual((await ctx.env.trace(question)).models, []);
        await remove(ctx, doc);
        return {
          changedDuringParentRead: change,
          obsoleteEvidenceReturned: false,
          modelCalls: 0,
          cleanup: true,
        };
      },
    );
}
module.exports = { register };
