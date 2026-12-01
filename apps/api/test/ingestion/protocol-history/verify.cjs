const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildFreeze, compareFreeze } = require('../protocol/freeze.cjs');
const { digest } = require('../protocol/validate.cjs');

const root = path.resolve(__dirname, '../../../../..');
const reference = '181eab7404fd28689d195e58aee9cd360f34e9a3';
const manifest = 'benchmarks/ingestion-acceptance-v1/freeze.json';

// The R0 lockfile describes the historical environment, not every future UI build.
// All other frozen inputs must still match; current dependencies are tested by CI.
function compareWorkingInputs(current, frozen) {
  assert.match(current.files['pnpm-lock.yaml'] ?? '', /^[a-f0-9]{64}$/);
  const historical = structuredClone(current);
  historical.files['pnpm-lock.yaml'] = frozen.files['pnpm-lock.yaml'];
  historical.inventorySha256 = digest(JSON.stringify(historical.files));
  compareFreeze(historical, frozen);
}

async function verifyWorkingInputs() {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, maxBuffer: 128 * 1024 * 1024 });
  const frozenBytes = git('show', `${reference}:${manifest}`);
  assert.deepEqual(
    await readFile(path.join(root, manifest)),
    frozenBytes,
    'Do not rewrite the historical freeze manifest',
  );
  const frozen = JSON.parse(frozenBytes);
  const current = await buildFreeze();
  compareWorkingInputs(current, frozen);
  return {
    frozenLockSha256: frozen.files['pnpm-lock.yaml'],
    currentLockSha256: current.files['pnpm-lock.yaml'],
  };
}

async function verifyHistoricalProtocol() {
  await verifyWorkingInputs();
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, maxBuffer: 128 * 1024 * 1024 });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'knowbase-r0-'));
  try {
    execFileSync('tar', ['-x', '-C', directory], {
      input: git('archive', reference),
    });
    const options = {
      cwd: directory,
      env: {
        ...process.env,
        GIT_DIR: git('rev-parse', '--absolute-git-dir').toString().trim(),
      },
      stdio: 'inherit',
    };
    execFileSync(
      process.execPath,
      ['apps/api/test/ingestion/protocol/freeze.cjs', 'verify'],
      options,
    );
    execFileSync(
      process.execPath,
      ['--test', 'apps/api/test/ingestion/protocol/protocol.test.cjs'],
      options,
    );
    return {
      status: 'historical-protocol-verified',
      reference,
      currentDependencies: 'not-verified-by-historical-protocol',
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (require.main === module)
  verifyHistoricalProtocol()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });

module.exports = {
  compareWorkingInputs,
  verifyWorkingInputs,
  verifyHistoricalProtocol,
};
