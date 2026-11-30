const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  access,
} = require('node:fs/promises');
const { createServer } = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { crosscheck } = require('./crosscheck.cjs');
const { root } = require('../assessment/dataset.cjs');
const directory = path.join(root, 'benchmarks/answer-explanations-v1');

test('default CLI path is an offline preview: no credential read or fetch, acceptance stays complete', async () => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'eval-preview-'));
  const original = globalThis.fetch;
  const env = process.env.QUALITY_RUNTIME_ENV_FILE;
  globalThis.fetch = () => {
    throw Error('preview must not call network');
  };
  process.env.QUALITY_RUNTIME_ENV_FILE = '/file-that-does-not-exist';
  try {
    const report = await crosscheck(path.join(output, 'plan'), directory, {
      model: 'deepseek-flash',
      cases: 'partial-audit,unknown-reason',
    });
    assert.equal(report.status, 'plan-only-no-model-calls');
    assert.equal(report.budget.calls, 0);
    assert.equal(report.plan.positions, 2);
    assert.ok(report.promptBytes.every((p) => p.repair > p.initial));
    await assert.rejects(
      access(path.join(output, 'plan/telemetry.jsonl')),
    );
    assert.equal(
      JSON.parse(await readFile(path.join(output, 'plan/report.json')))
        .plan.model,
      'deepseek-flash',
    );
    await assert.rejects(
      crosscheck(path.join(output, 'invalid'), directory, {
        model: 'deepseek-flash',
        profile: 'acceptance',
        cases: 'partial-audit',
      }),
    );
    await assert.rejects(access(path.join(output, 'invalid')));
  } finally {
    globalThis.fetch = original;
    if (env === undefined) delete process.env.QUALITY_RUNTIME_ENV_FILE;
    else process.env.QUALITY_RUNTIME_ENV_FILE = env;
    await rm(output, { recursive: true, force: true });
  }
});

test('real SDK over local fake HTTP honors Flash selection, single-pass, repair budget, usage and durable failure output', async () => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'eval-sdk-'));
  const original = globalThis.fetch;
  const env = process.env.QUALITY_RUNTIME_ENV_FILE;
  let mode = 'normal',
    calls = 0;
  const received = [];
  const server = createServer(async (req, res) => {
    calls++;
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    received.push(body);
    res.setHeader('Content-Type', 'application/json');
    if (mode === 'quota') {
      res.writeHead(402);
      res.end(JSON.stringify({ error: { message: 'REMOTE_SECRET' } }));
      return;
    }
    const content =
      mode === 'repair'
        ? 'invalid JSON'
        : JSON.stringify({ status: 'insufficient', claims: [] });
    res.end(
      JSON.stringify({
        id: 'test',
        object: 'chat.completion',
        created: 1,
        model: 'flash-local-fixture',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
          },
        ],
        ...(mode === 'missing-usage'
          ? {}
          : {
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
              },
            }),
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const file = path.join(output, 'runtime.env');
    await writeFile(
      file,
      `DEEPSEEK_API_KEY=LOCAL_SECRET\nDEEPSEEK_MODEL=deepseek-v4-pro\nDEEPSEEK_BASE_URL=http://127.0.0.1:${server.address().port}/v1\n`,
    );
    process.env.QUALITY_RUNTIME_ENV_FILE = file;
    const options = {
      model: 'deepseek-flash',
      cases: 'unknown-reason',
      execute: true,
    };
    let report = await crosscheck(
      path.join(output, 'normal'),
      directory,
      options,
    );
    assert.equal(report.records.length, 1);
    assert.equal(calls, 1);
    assert.equal(report.budget.observedTokens, 15);
    assert.equal(report.status, 'collected-requires-semantic-review');
    assert.equal(received[0].model, 'deepseek-flash');
    assert.deepEqual(received[0].thinking, { type: 'disabled' });
    assert.equal(received[0].max_tokens, 4096);
    assert.ok(!JSON.stringify(received).includes('requiredFacts'));
    mode = 'repair';
    calls = 0;
    report = await crosscheck(path.join(output, 'repair'), directory, {
      ...options,
      'max-calls': '1',
    });
    assert.equal(
      calls,
      1,
      'the format repair must be blocked before a second paid call',
    );
    assert.equal(report.status, 'stopped-evaluation-budget');
    assert.equal(report.records[0].stopReason, 'call-limit');
    assert.equal(report.budget.calls, 1);
    mode = 'normal';
    calls = 0;
    report = await crosscheck(path.join(output, 'too-small'), directory, {
      ...options,
      'max-tokens': '1',
    });
    assert.equal(calls, 0);
    assert.equal(report.status, 'stopped-evaluation-budget');
    for (mode of ['quota', 'missing-usage']) {
      calls = 0;
      report = await crosscheck(path.join(output, mode), directory, {
        ...options,
        profile: 'acceptance',
        cases: undefined,
      });
      assert.equal(calls, 1);
      assert.notEqual(report.status, 'collected-requires-semantic-review');
      assert.equal(report.budget.unknownUsageCalls, 1);
      assert.ok(report.budget.accountedTokens > 4096);
      const raw = await readFile(
        path.join(output, mode, 'telemetry.jsonl'),
        'utf8',
      );
      assert.ok(
        !raw.includes('REMOTE_SECRET') && !raw.includes('LOCAL_SECRET'),
      );
    }
    mode = 'normal';
    calls = 0;
    report = await crosscheck(path.join(output, 'acceptance'), directory, {
      ...options,
      profile: 'acceptance',
      cases: undefined,
    });
    assert.equal(
      calls,
      36,
      'acceptance retains every independent repeated request',
    );
    assert.equal(report.records.length, 36);
    assert.equal(report.budget.observedTokens, 36 * 15);
    assert.equal(report.plan.semanticAcceptance, 'not-verified');
    assert.equal(globalThis.fetch, original);
    process.env.QUALITY_RUNTIME_ENV_FILE = '/missing-file';
    report = await crosscheck(
      path.join(output, 'bad-setup'),
      directory,
      options,
    );
    assert.equal(report.status, 'failed-evaluation-setup-or-archive');
    assert.equal(report.budget.calls, 0);
    assert.equal(globalThis.fetch, original);
  } finally {
    if (env === undefined) delete process.env.QUALITY_RUNTIME_ENV_FILE;
    else process.env.QUALITY_RUNTIME_ENV_FILE = env;
    globalThis.fetch = original;
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await rm(output, { recursive: true, force: true });
  }
});
