const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { runPreflight } = require('./run-preflight.cjs');

test('CLI input failures save sanitized evidence, exclude environment secrets and refuse overwrite', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'knowbase-preflight-'));
  const keys = ['QUALITY_RUNTIME_ENV_FILE', 'MINERU_BASE_URL'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    const env = path.join(temp, 'private.env');
    await writeFile(
      env,
      'DEEPSEEK_API_KEY=LOCAL_SECRET\nMINERU_BASE_URL=file:///PRIVATE_ENDPOINT\n',
    );
    process.env.QUALITY_RUNTIME_ENV_FILE = env;
    delete process.env.MINERU_BASE_URL;
    const output = path.join(temp, 'bad-config');
    const report = await runPreflight(output);
    assert.equal(report.status, 'failed');
    assert.equal(report.modelEvaluation, 'not-run');
    assert.match(report.dependencySnapshot.frozenLockSha256, /^[a-f0-9]{64}$/);
    assert.match(report.dependencySnapshot.currentLockSha256, /^[a-f0-9]{64}$/);
    const bytes = await readFile(path.join(output, 'report.json'), 'utf8');
    for (const secret of ['LOCAL_SECRET', 'PRIVATE_ENDPOINT', 'private.env'])
      assert.ok(!bytes.includes(secret));
    await assert.rejects(runPreflight(output), /EEXIST/);
    process.env.QUALITY_RUNTIME_ENV_FILE = path.join(
      temp,
      'DO_NOT_LOG_PRIVATE_FILENAME',
    );
    const missing = await runPreflight(path.join(temp, 'missing'));
    assert.equal(missing.status, 'failed');
    assert.ok(!JSON.stringify(missing).includes('DO_NOT_LOG_PRIVATE_FILENAME'));
  } finally {
    for (const key of keys)
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    await rm(temp, { recursive: true, force: true });
  }
});
