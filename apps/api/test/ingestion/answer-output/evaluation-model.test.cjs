const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { mkdtemp, access, rm } = require('node:fs/promises');
const { requireFlash } = require('./evaluation-model.cjs');
const { crosscheck } = require('./crosscheck.cjs');
const { run } = require('../live/run.cjs');
const { root } = require('../assessment/dataset.cjs');

test('evaluation permits canonical Flash only, including complete acceptance', () => {
  assert.equal(requireFlash('deepseek-flash'), 'deepseek-flash');
  for (const model of [
    'deepseek-v4-pro',
    'deepseek-pro',
    'deepseek-chat',
    'deepseek-v4-flash',
    undefined,
    '',
  ])
    assert.throws(() => requireFlash(model), /only deepseek-flash/);
});

test('legacy Pro full HTTP protocol and Pro crosscheck stop before archive, services or network', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flash-only-'));
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw Error('must not contact network');
  };
  try {
    await assert.rejects(
      run(path.join(directory, 'legacy')),
      /only deepseek-flash/,
    );
    await assert.rejects(
      crosscheck(
        path.join(directory, 'pro'),
        path.join(root, 'benchmarks/answer-explanations-v1'),
        { model: 'deepseek-v4-pro', execute: true },
      ),
      /only deepseek-flash/,
    );
    await assert.rejects(access(path.join(directory, 'legacy')));
    await assert.rejects(access(path.join(directory, 'pro')));
    const child = spawnSync(
      process.execPath,
      [path.join(__dirname, '../live/api.cjs')],
      {
        env: { ...process.env, DEEPSEEK_MODEL: 'deepseek-v4-pro' },
        encoding: 'utf8',
      },
    );
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /only deepseek-flash/);
  } finally {
    globalThis.fetch = original;
    await rm(directory, { recursive: true, force: true });
  }
});
