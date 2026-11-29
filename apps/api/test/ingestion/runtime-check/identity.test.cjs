const { test } = require('node:test');
const assert = require('node:assert/strict');
const { digest } = require('../protocol/validate.cjs');
const { bgeIdentity, mineruIdentity } = require('./identity.cjs');

test('BGE snapshot requires exact manifest, packages and every file hash', () => {
  const manifest = {
    runtime: { torch: 'fixed' },
    model: {
      files_sha256: { weight: 'abc' },
      revision: 'rev',
      precision: 'float16',
    },
  };
  const bytes = JSON.stringify(manifest);
  const snapshot = {
    schema: 'bge-runtime-snapshot-v1',
    packages: manifest.runtime,
    files: manifest.model.files_sha256,
    manifestSha256: digest(bytes),
  };
  assert.equal(bgeIdentity(snapshot, manifest, bytes).status, 'matched');
  for (const patch of [
    { packages: { torch: 'other' } },
    { files: {} },
    { manifestSha256: 'changed' },
  ])
    assert.throws(() =>
      bgeIdentity({ ...snapshot, ...patch }, manifest, bytes),
    );
});

test('MinerU snapshot verifies the actual package, contents and recorded digest together', () => {
  const packages = [{ name: 'mineru', version: '4.2.3' }],
    models = [{ file: '权重.json', sha256: 'abc' }];
  const pythonJson =
    '{"models": [{"file": "\\u6743\\u91cd.json", "sha256": "abc"}], "packages": [{"name": "mineru", "version": "4.2.3"}]}';
  const expected = {
    package: '4.2.3',
    expectedRuntimeSha256: digest(pythonJson),
  };
  const snapshot = {
    schema: 'mineru-runtime-snapshot-v1',
    packages,
    models,
    sha256: expected.expectedRuntimeSha256,
  };
  assert.equal(mineruIdentity(snapshot, expected).status, 'matched');
  assert.throws(
    () => mineruIdentity({ ...snapshot, models: [] }, expected),
    /inconsistent/,
  );
  assert.throws(
    () => mineruIdentity(snapshot, { ...expected, package: 'new' }),
    /package drift/,
  );
  assert.throws(
    () =>
      mineruIdentity(snapshot, {
        ...expected,
        expectedRuntimeSha256: 'changed',
      }),
    /runtime drift/,
  );
});
