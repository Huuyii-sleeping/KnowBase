const { test } = require('node:test');
const assert = require('node:assert/strict');
const { digest } = require('../protocol/validate.cjs');
const { audit } = require('./audit.cjs');
function fixture() {
  const body = '关键事实';
  const data = {
    documents: [
      {
        id: 'one',
        status: 'PUBLISHED',
        visibility: 'TEAM',
        sha256: digest(body),
      },
      {
        id: 'private',
        status: 'PUBLISHED',
        visibility: 'PRIVATE',
        sha256: digest(body),
      },
    ],
    questions: [
      { id: 'q', question: '问题?', forbiddenAnswerSpans: ['SECRET'] },
    ],
    protocol: { identities: { answer: { requestedModel: 'fixed' } } },
  };
  const source = (id, documentId) => ({
    id,
    documentId,
    version: 1,
    originalSha256: digest(body),
    bodySha256: digest(body),
    markdown: body,
    heads: ['rag', 'kg', 'search'].map((p) => ({
      pipeline: p,
      generation: p,
      version: 1,
      deleted: false,
    })),
    chunks: [
      {
        content: body,
        ingestion: {
          contentHash: digest(body),
          ranges: [{ start: 0, end: body.length }],
        },
      },
    ],
  });
  const sources = [
    source('one', 'uuid'),
    source('private', 'private-uuid'),
  ];
  const observations = {
    records: [
      {
        id: 'q',
        repeat: 1,
        answer: { httpStatus: 201, startedAt: '2026-11-29T00:00:00Z' },
      },
    ],
  };
  const events = [
    {
      type: 'request-start',
      route: '/rag/answer',
      requestId: 'r',
      at: '2026-11-29T00:00:00Z',
    },
    {
      type: 'rerank',
      requestId: 'r',
      items: [{ documentId: 'uuid' }],
      fallback: false,
    },
    {
      type: 'answer-model',
      requestId: 'r',
      messages: [{ content: '问题：问题? 关键事实' }],
      requestedModel: 'fixed',
      httpStatus: 200,
      response: {
        model: 'actual',
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      },
    },
    { type: 'request-end', requestId: 'r', httpStatus: 201 },
  ];
  return { data, observations, sources, events };
}
test('audit binds request scope, model identities, usage and source hashes', () => {
  const f = fixture(),
    r = audit(f.data, f.observations, f.sources, f.events);
  assert.equal(r.questions[0].actualCalls, 1);
  assert.equal(r.questions[0].usage.total, 3);
  assert.deepEqual(r.questions[0].actualModels, ['actual']);
});
test('missing telemetry, stale heads, corrupt hashes and prompt/ACL leakage fail audit', () => {
  for (const change of [
    (f) => {
      f.events.pop();
    },
    (f) => {
      f.sources[0].heads[0].version = 2;
    },
    (f) => {
      f.sources[0].chunks[0].ingestion.contentHash = 'bad';
    },
    (f) => {
      f.events[2].messages[0].content = 'different question';
    },
    (f) => {
      f.events[2].messages[0].content += ' SECRET';
    },
    (f) => {
      f.events[1].items[0].documentId = 'private-uuid';
    },
    (f) => {
      f.events[2].messages[0].content += ' private-uuid';
    },
    (f) => {
      f.events[0].at = '2025-01-01T00:00:00Z';
    },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() =>
      audit(f.data, f.observations, f.sources, f.events),
    );
  }
});
