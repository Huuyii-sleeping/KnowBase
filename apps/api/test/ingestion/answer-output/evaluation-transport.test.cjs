const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { requestBudget } = require('./request-budget.cjs');
const { evaluationTransport } = require('./evaluation-transport.cjs');
const request = {
  model: 'flash',
  thinking: { type: 'disabled' },
  stream: false,
  messages: [{ role: 'user', content: 'test' }],
  max_tokens: 4096,
};

test('transport enforces actual-call limits, records usage, and never logs credentials or endpoint', async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'eval-transport-'),
  );
  try {
    const budget = requestBudget({
      model: 'flash',
      maxCalls: 1,
      maxTokens: 10000,
    });
    let calls = 0;
    const output = path.join(directory, 'telemetry.jsonl');
    const fetcher = evaluationTransport({
      baseURL: 'https://private.example/v1/',
      budget,
      output,
      fetcher: async () => {
        calls++;
        return Response.json({
          model: 'flash',
          usage: {
            prompt_tokens: 10,
            completion_tokens: 2,
            total_tokens: 12,
          },
          choices: [],
        });
      },
    });
    const init = {
      body: JSON.stringify(request),
      headers: { Authorization: 'Bearer SECRET' },
    };
    assert.equal(
      (await fetcher('https://private.example/v1/chat/completions', init))
        .status,
      200,
    );
    await assert.rejects(
      fetcher('https://private.example/v1/chat/completions', init),
      (e) => e.reason === 'call-limit',
    );
    await assert.rejects(
      fetcher('https://other.example/chat/completions', init),
    );
    assert.equal(calls, 1);
    const raw = await readFile(output, 'utf8');
    assert.ok(!raw.includes('SECRET') && !raw.includes('private.example'));
    assert.equal(raw.trim().split('\n').length, 1);
    assert.equal(budget.snapshot().observedTokens, 12);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('HTTP errors, bad responses and telemetry write failures stop further sends and preserve error privacy', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'eval-errors-'));
  try {
    for (const kind of ['http', 'network', 'json', 'usage', 'disk']) {
      const budget = requestBudget({
        model: 'flash',
        maxCalls: 4,
        maxTokens: 30000,
      });
      let calls = 0;
      const output =
        kind === 'disk'
          ? directory
          : path.join(directory, kind + '.jsonl');
      const fetcher = evaluationTransport({
        baseURL: 'https://local.test',
        budget,
        output,
        fetcher: async () => {
          calls++;
          if (kind === 'network') throw Error('REMOTE_SECRET');
          if (kind === 'http')
            return new Response('REMOTE_SECRET', { status: 402 });
          if (kind === 'json') return new Response('invalid JSON');
          return Response.json({
            model: 'flash',
            ...(kind === 'usage'
              ? {}
              : {
                  usage: {
                    prompt_tokens: 1,
                    completion_tokens: 1,
                    total_tokens: 2,
                  },
                }),
          });
        },
      });
      const send = () =>
        fetcher('https://local.test/chat/completions', {
          body: JSON.stringify(request),
        });
      await send().catch(() => {});
      await assert.rejects(send());
      assert.equal(calls, 1);
      if (kind !== 'disk')
        assert.ok(
          !(await readFile(output, 'utf8')).includes('REMOTE_SECRET'),
        );
      assert.ok(budget.snapshot().stopReason);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
