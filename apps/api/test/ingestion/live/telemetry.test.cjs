const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { installTelemetry } = require('./telemetry.cjs');

test('passive telemetry distinguishes actual BGE success, bypass and failure while preserving results', async () => {
  const output = await mkdtemp(
    path.join(os.tmpdir(), 'knowbase-telemetry-'),
  );
  try {
    class Bge {
      async score() {
        if (this.fail) throw Error('model error');
        return new Map([['c', 1]]);
      }
    }
    class Hybrid {
      model = new Bge();
      constructor() {
        this.model.settings = { mode: 'bge' };
      }
      async rerank(query, candidates) {
        if (query === 'cooldown' || !candidates.length) return [];
        try {
          await this.model.score();
          return candidates;
        } catch {
          return [];
        }
      }
    }
    const file = path.join(output, 'trace.jsonl');
    const trace = installTelemetry({
      Hybrid,
      Bge,
      answerOrigin: 'https://answer.example',
      output: file,
      fetcher: async () =>
        new Response(
          JSON.stringify({
            model: 'actual-revision',
            usage: { total_tokens: 3 },
          }),
        ),
    });
    const request = { path: '/rag/answer' },
      completion = new EventEmitter();
    completion.statusCode = 201;
    await new Promise((resolve, reject) =>
      trace.middleware(request, completion, () => {
        (async () => {
          request.body = { question: 'synthetic' };
          const hybrid = new Hybrid();
          assert.deepEqual(
            await hybrid.rerank('normal', [{ chunkId: 'c' }]),
            [{ chunkId: 'c' }],
          );
          assert.deepEqual(
            await hybrid.rerank('cooldown', [{ chunkId: 'c' }]),
            [],
          );
          hybrid.model.fail = true;
          await hybrid.rerank('failure', [{ chunkId: 'c' }]);
          await hybrid.rerank('empty', []);
          const response = await trace.fetch(
            'https://answer.example/chat/completions',
            {
              headers: { Authorization: 'Bearer DO_NOT_LOG' },
              body: JSON.stringify({
                model: 'alias',
                messages: [{ role: 'user', content: 'synthetic' }],
              }),
            },
          );
          assert.equal((await response.json()).model, 'actual-revision');
          completion.emit('finish');
        })().then(resolve, reject);
      }),
    );
    const raw = await readFile(file, 'utf8'),
      rows = raw.trim().split('\n').map(JSON.parse);
    assert.ok(
      !raw.includes('DO_NOT_LOG') && !raw.includes('answer.example'),
    );
    const ranks = rows.filter((r) => r.type === 'rerank');
    assert.deepEqual(
      ranks.map((r) => r.fallback),
      [false, true, true, false],
    );
    assert.ok(rows.every((r) => r.requestId === rows[0].requestId));
    assert.equal(
      rows.find((r) => r.type === 'answer-model').response.model,
      'actual-revision',
    );
    assert.equal(rows.at(-1).type, 'request-end');
    assert.equal(
      rows.at(-1).inputSha256,
      createHash('sha256')
        .update(JSON.stringify(request.body))
        .digest('hex'),
    );
    assert.equal(rows[0].inputSha256, undefined);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

test('HTTP model errors preserve the adapter response without copying remote error bodies', async () => {
  const output = await mkdtemp(
    path.join(os.tmpdir(), 'knowbase-telemetry-'),
  );
  try {
    class Bge {
      async score() {}
    }
    class Hybrid {
      async rerank() {}
    }
    const file = path.join(output, 'trace.jsonl');
    const trace = installTelemetry({
      Hybrid,
      Bge,
      answerOrigin: 'https://answer.example',
      output: file,
      fetcher: async () => new Response('REMOTE_SECRET', { status: 401 }),
    });
    const response = await trace.fetch(
      'https://answer.example/chat/completions',
      { body: '{}' },
    );
    assert.equal(response.status, 401);
    assert.equal(await response.text(), 'REMOTE_SECRET');
    assert.ok(!(await readFile(file, 'utf8')).includes('REMOTE_SECRET'));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
