const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { collectQuestions, documentMap } = require('./collect.cjs');

function fixture() {
  return {
    documents: [{ id: 'safe' }, { id: 'private' }],
    identity: { inventorySha256: 'frozen' },
    questions: [
      {
        id: 'q',
        question: '当前预算是多少？',
        requiredFacts: ['不应发送的金标'],
      },
    ],
    protocol: { quality: { repeats: 3, queryTopK: 5 } },
  };
}
const bindings = [
  { id: 'safe', documentId: 'uuid-1' },
  { id: 'private', documentId: 'uuid-2' },
];

test('real local HTTP collection preserves every repeat, raw IDs and failures without sending gold', async () => {
  const received = [],
    saved = [],
    stages = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    received.push({ route: req.url, body: JSON.parse(text) });
    res.setHeader('Content-Type', 'application/json');
    if (received.length === 4) {
      res.writeHead(500);
      res.end('{}');
      return;
    }
    const item = {
      documentId: 'uuid-1',
      sourceId: 'S1',
      content: '原始事实',
    };
    res.writeHead(201);
    res.end(
      JSON.stringify(
        req.url === '/search/hybrid'
          ? { items: [item] }
          : {
              status: 'answered',
              answer: '预算',
              contexts: [item],
              citations: [item],
            },
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const data = fixture();
    const result = await collectQuestions(data, bindings, {
      request: async (method, route, body) => {
        const response = await fetch(
          `http://127.0.0.1:${server.address().port}${route}`,
          {
            method,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(2000),
          },
        );
        return {
          httpStatus: response.status,
          body: await response.json(),
        };
      },
      fallbackCount: () => 0,
      append: async (record) => saved.push(record),
      appendStage: async (stage) => stages.push(stage),
    });
    assert.equal(result.records.length, 3);
    assert.equal(saved.length, 3);
    assert.equal(stages.length, 6);
    assert.equal(stages[0].stage, 'retrieval');
    assert.equal(stages[1].stage, 'answer');
    assert.equal(result.records[1].answer.status, 'error');
    assert.equal(result.records[1].answer.httpStatus, 500);
    assert.deepEqual(result.records[1].answer.raw, {});
    assert.equal(result.records[2].answer.status, 'ok');
    assert.equal(
      result.records[0].retrieval.raw.items[0].documentId,
      'uuid-1',
    );
    assert.equal(result.records[0].retrieval.items[0].documentId, 'safe');
    assert.equal(result.records[0].bgeFallbackRequests, 0);
    assert.equal(received.length, 6);
    assert.ok(!JSON.stringify(received).includes('不应发送的金标'));
    assert.deepEqual(received[0].body, {
      query: data.questions[0].question,
      topK: 5,
    });
    assert.deepEqual(received[1].body, {
      question: data.questions[0].question,
      topK: 5,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('unbound sources remain unauthorized, missing telemetry stays unknown and raw exception secrets are excluded', async () => {
  const data = fixture();
  let calls = 0;
  const result = await collectQuestions(data, bindings, {
    request: async () => {
      if (++calls % 2 === 0) throw Error('Authorization: Bearer SECRET');
      return {
        httpStatus: 201,
        body: { items: [{ documentId: 'foreign', content: 'unsafe' }] },
      };
    },
    append: async () => {},
    appendStage: async () => {},
  });
  assert.equal(
    result.records[0].retrieval.items[0].documentId,
    'unbound:foreign',
  );
  assert.equal(result.records[0].bgeFallbackRequests, null);
  assert.ok(!JSON.stringify(result).includes('SECRET'));
});

test('invalid bindings reject before requests and archive failures stop further calls', async () => {
  for (const invalid of [
    [],
    [bindings[0], bindings[0]],
    [bindings[0], { id: 'private', documentId: 'uuid-1' }],
  ])
    assert.throws(() => documentMap(fixture(), invalid));
  let calls = 0;
  await assert.rejects(
    collectQuestions(fixture(), bindings, {
      request: async () => {
        calls++;
        throw Error('network');
      },
      append: async () => {
        throw Error('disk full');
      },
      appendStage: async () => {},
    }),
    /disk full/,
  );
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(
    collectQuestions(fixture(), bindings, {
      request: async () => {
        calls++;
        return { httpStatus: 201, body: { items: [] } };
      },
      append: async () => {},
      appendStage: async () => {
        throw Error('stage disk full');
      },
    }),
    /stage disk full/,
  );
  assert.equal(calls, 1);
});

test('malformed raw API output is retained instead of being dropped', async () => {
  const result = await collectQuestions(fixture(), bindings, {
    request: async () => ({
      httpStatus: 201,
      body: { badShape: 'invalid but observed' },
    }),
    append: async () => {},
    appendStage: async () => {},
    fallbackCount: () => {
      throw Error('telemetry unavailable');
    },
  });
  assert.equal(result.records[0].retrieval.status, 'error');
  assert.deepEqual(result.records[0].retrieval.raw, {
    badShape: 'invalid but observed',
  });
  assert.equal(result.records[0].bgeFallbackRequests, null);
});
