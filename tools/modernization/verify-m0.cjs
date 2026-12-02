// Offline baseline/fixture verification only. Never creates clients or reads .env.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const {
  localPath,
  validateDevelopment,
  validateLegacy,
} = require('./fixture-contract.cjs');
const root = path.resolve(__dirname, '../..');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function verify(base = root) {
  const manifest = JSON.parse(
    fs.readFileSync(
      path.join(base, 'docs/baselines/modernization-m0-2026-12-02.json'),
    ),
  );
  assert.equal(manifest.schema, 'modernization-m0-v1');
  assert.match(manifest.baselineCommit, /^[a-f0-9]{40}$/);
  let workingSourceDrift = 0;
  for (const item of manifest.frozenSourceFiles) {
    const filename = localPath(base, item.path);
    const frozen = execFileSync(
      'git',
      ['show', `${manifest.baselineCommit}:${item.path}`],
      { cwd: base, maxBuffer: 16 * 1024 * 1024 },
    );
    assert.equal(
      digest(frozen),
      item.sha256,
      `Frozen Git source mismatch: ${item.path}`,
    );
    if (
      !fs.existsSync(filename) ||
      digest(fs.readFileSync(filename)) !== item.sha256
    )
      workingSourceDrift++;
  }
  for (const item of manifest.fixtureFiles) {
    assert.equal(
      digest(fs.readFileSync(localPath(base, item.path))),
      item.sha256,
      `Fixture mismatch: ${item.path}`,
    );
  }
  const directory = path.join(base, 'benchmarks/rag-modernization-v1');
  const development = validateDevelopment(
    JSON.parse(fs.readFileSync(path.join(directory, 'development.json'))),
    (file) => fs.readFileSync(localPath(directory, file), 'utf8'),
  );
  const legacy = validateLegacy(
    JSON.parse(fs.readFileSync(path.join(directory, 'legacy32.json'))),
  );
  return {
    baselineCommit: manifest.baselineCommit,
    frozenSources: manifest.frozenSourceFiles.length,
    frozenFixtures: manifest.fixtureFiles.length,
    workingSourceDrift,
    legacy,
    development,
    externalModelCalls: 0,
    newComponentsStarted: false,
  };
}
if (require.main === module) {
  try {
    process.stdout.write(JSON.stringify(verify(), null, 2) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
module.exports = {
  digest,
  verify,
};
