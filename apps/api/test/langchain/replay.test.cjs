const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const { replayRetrieval } = require('./replay-retrieval.cjs');
const { replaySdk } = require('./replay-sdk.cjs');
const fixture = () =>
  load('search/langchain/search-item.fixture.js').searchItemFixture();
const corpus = { cases: [{ id: 'fixture', question: '金额是多少？' }] };
function retrieval() {
  return [
    {
      queryId: 'fixture',
      round: 1,
      backend: 'milvus',
      trace: {
        bgeSelected: true,
        reranked: [fixture()],
        context: { items: [fixture()] },
        generation: { claims: [] },
      },
      response: { answer: '没有足够依据' },
    },
  ];
}
function batch() {
  const claims = [
    { text: '金额为32元。', evidence: [{ sourceId: 'S1', quote: '32元' }] },
  ];
  return [
    {
      name: 'small-fixture',
      data: {
        records: [
          {
            id: 'fixture',
            round: 1,
            variant: 'gateway',
            result: {
              answer: '金额为32元。 [S1]',
              status: 'answered',
              claims,
              sourceIds: ['S1'],
              attempts: [{ prompt: '金额是多少？' }],
            },
          },
        ],
      },
      logs: [
        {
          messages: [{ role: 'user', content: '金额是多少？' }],
          response: {
            id: 'fixture',
            object: 'chat.completion',
            created: 1,
            model: 'deepseek-flash',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({ status: 'answered', claims }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 8,
              total_tokens: 20,
              prompt_tokens_details: { cached_tokens: 7 },
            },
          },
        },
      ],
    },
  ];
}
test('small retrieval fixture preserves provenance and context without a running database', async () => {
  const rows = await replayRetrieval(retrieval(), corpus);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].equal, true);
  assert.match(rows[0].contextSha256, /^[a-f0-9]{64}$/);
});
test('retrieval replay rejects malformed source identity rather than recording parity', async () => {
  const records = retrieval();
  records[0].trace.reranked[0].documentId = '';
  await assert.rejects(replayRetrieval(records, corpus));
});
test('small SDK fixture verifies wire parameters, returned model, usage and grounded claims locally', async () => {
  const result = await replaySdk(batch(), retrieval());
  assert.equal(result.requestCount, 1);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].equal, true);
});
test('SDK replay rejects result drift, closes the fixture server and permits another run', async () => {
  const changed = batch();
  changed[0].data.records[0].result.answer = '错误答案';
  await assert.rejects(replaySdk(changed, retrieval()), {
    code: 'ERR_ASSERTION',
  });
  assert.equal((await replaySdk(batch(), retrieval())).requestCount, 1);
});
