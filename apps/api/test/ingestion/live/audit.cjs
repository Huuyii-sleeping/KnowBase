const assert = require('node:assert/strict');
const { digest } = require('../protocol/validate.cjs');

function audit(data, observations, sources, events) {
  const report = {
    sources: [],
    questions: [],
    limitations: [
      'Prompt audit covers captured text-model calls only; not KG extraction correctness',
      'Chronological requests plus AsyncLocalStorage requestId correlate this serial baseline',
    ],
  };
  for (const doc of data.documents) {
    const s = sources.find((s) => s.id === doc.id);
    assert.ok(s, 'Missing persisted source');
    assert.equal(s.originalSha256, doc.sha256);
    assert.equal(s.bodySha256, digest(s.markdown));
    if (doc.status === 'DRAFT') assert.equal(s.chunks.length, 0);
    else {
      assert.equal(s.heads.length, 3);
      assert.ok(
        s.heads.every(
          (h) => h.generation && !h.deleted && h.version === s.version,
        ),
      );
      assert.ok(s.chunks.length > 0);
    }
    for (const c of s.chunks) {
      assert.equal(c.ingestion.contentHash, digest(c.content));
      assert.ok(c.ingestion.ranges.length > 0);
      assert.ok(
        c.ingestion.ranges.every(
          (r) =>
            Number.isInteger(r.start) &&
            Number.isInteger(r.end) &&
            r.start >= 0 &&
            r.end > r.start &&
            r.end <= s.markdown.length,
        ),
      );
    }
    report.sources.push({
      id: doc.id,
      chunks: s.chunks.length,
      hashesAndHeads: true,
    });
  }
  const restricted = sources
    .filter((s) => {
      const doc = data.documents.find((d) => d.id === s.id);
      return doc.status !== 'PUBLISHED' || doc.visibility !== 'TEAM';
    })
    .map((s) => s.documentId);
  const sentinels = data.questions.flatMap((q) => q.forbiddenAnswerSpans);
  const starts = events.filter(
    (e) => e.type === 'request-start' && e.route.endsWith('/rag/answer'),
  );
  assert.ok(
    starts.length >= observations.records.length,
    'Missing request telemetry',
  );
  for (const [i, row] of observations.records.entries()) {
    const question = data.questions.find((q) => q.id === row.id);
    const start = starts[i];
    const calls = events.filter(
      (e) => e.requestId === start.requestId && e.type === 'answer-model',
    );
    const end = events.find(
      (e) => e.requestId === start.requestId && e.type === 'request-end',
    );
    assert.ok(
      end && end.httpStatus === row.answer.httpStatus,
      'Mismatched request completion',
    );
    assert.ok(
      Math.abs(Date.parse(start.at) - Date.parse(row.answer.startedAt)) <
        2000,
      'Request order/time mismatch',
    );
    const ranks = events.filter(
      (e) => e.requestId === start.requestId && e.type === 'rerank',
    );
    for (const rank of ranks)
      assert.ok(
        rank.items.every((item) => !restricted.includes(item.documentId)),
        'Restricted rerank source',
      );
    for (const call of calls) {
      const text = JSON.stringify(call.messages);
      assert.ok(
        text.includes('问题：' + question.question),
        'Model prompt/question mismatch',
      );
      assert.ok(
        !restricted.some((id) => text.includes(id)),
        'Restricted ID in model prompt',
      );
      assert.ok(
        !sentinels.some((s) => text.includes(s)),
        'Restricted sentinel in model prompt',
      );
      assert.equal(
        call.requestedModel,
        data.protocol.identities.answer.requestedModel,
      );
      assert.equal(call.httpStatus, 200, 'Model call failed');
      assert.ok(call.response?.model, 'Missing actual response model');
    }
    report.questions.push({
      id: row.id,
      repeat: row.repeat,
      requestId: start.requestId,
      actualCalls: calls.length,
      actualModels: [...new Set(calls.map((c) => c.response.model))],
      fingerprints: [
        ...new Set(
          calls.map((c) => c.response.system_fingerprint || null),
        ),
      ],
      modelResponses: calls.map((c) => ({
        sha256: digest(JSON.stringify(c.response)),
        at: c.at,
      })),
      fallback: ranks.filter((r) => r.fallback).length,
      promptAccessChecked: true,
      usage: calls.reduce(
        (total, c) => {
          const u = c.response.usage;
          if (
            !u ||
            !['prompt_tokens', 'completion_tokens', 'total_tokens'].every(
              (k) => Number.isInteger(u[k]) && u[k] >= 0,
            )
          )
            total.unmeasuredCalls++;
          else {
            total.observedCalls++;
            total.prompt += u.prompt_tokens;
            total.completion += u.completion_tokens;
            total.total += u.total_tokens;
          }
          return total;
        },
        {
          observedCalls: 0,
          unmeasuredCalls: 0,
          prompt: 0,
          completion: 0,
          total: 0,
        },
      ),
    });
  }
  return report;
}
module.exports = { audit };
