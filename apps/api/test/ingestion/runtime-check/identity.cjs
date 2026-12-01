const assert = require('node:assert/strict');
const { digest } = require('../protocol/validate.cjs');

function bgeIdentity(snapshot, manifest, manifestBytes) {
  assert.equal(snapshot.schema, 'bge-runtime-snapshot-v1');
  assert.equal(
    snapshot.manifestSha256,
    digest(manifestBytes),
    'BGE manifest drift',
  );
  assert.deepEqual(
    snapshot.packages,
    manifest.runtime,
    'BGE dependency drift',
  );
  assert.deepEqual(
    snapshot.files,
    manifest.model.files_sha256,
    'BGE weights drift',
  );
  return {
    status: 'matched',
    manifestSha256: snapshot.manifestSha256,
    revision: manifest.model.revision,
    precision: manifest.model.precision,
  };
}

function mineruIdentity(snapshot, expected) {
  assert.equal(snapshot.schema, 'mineru-runtime-snapshot-v1');
  assert.equal(
    snapshot.sha256,
    expected.expectedRuntimeSha256,
    'MinerU runtime drift',
  );
  // Match the historical Python snapshot's canonical JSON serialization.
  // Reproduce Python's sorted JSON without changing string contents.
  const pythonJson = (value) => {
    if (Array.isArray(value))
      return '[' + value.map(pythonJson).join(', ') + ']';
    if (value && typeof value === 'object')
      return (
        '{' +
        Object.keys(value)
          .sort()
          .map((k) => pythonJson(k) + ': ' + pythonJson(value[k]))
          .join(', ') +
        '}'
      );
    return JSON.stringify(value).replace(
      /[^\x00-\x7f]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
    );
  };
  assert.equal(
    digest(
      pythonJson({ packages: snapshot.packages, models: snapshot.models }),
    ),
    snapshot.sha256,
    'MinerU snapshot is internally inconsistent',
  );
  assert.equal(
    snapshot.packages.find((p) => p.name.toLowerCase() === 'mineru')
      ?.version,
    expected.package,
    'MinerU package drift',
  );
  return {
    status: 'matched',
    runtimeSha256: snapshot.sha256,
    python: snapshot.python,
  };
}
module.exports = { bgeIdentity, mineruIdentity };
