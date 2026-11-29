const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { parseEnv } = require('node:util');
const os = require('node:os');
const { dataset } = require('../assessment/dataset.cjs');
const { newArchive } = require('../assessment/archive.cjs');
const {
  fingerprint,
  gitState,
  root,
} = require('../complex-quality/trace.cjs');
const { digest } = require('../protocol/validate.cjs');
const { bgeIdentity, mineruIdentity } = require('./identity.cjs');
const { preflight } = require('./preflight.cjs');

async function runPreflight(output) {
  const data = await dataset();
  const save = await newArchive(output);
  const report = {
    schema: 'ingestion-runtime-check-v1',
    createdAt: new Date().toISOString(),
    git: gitState(),
    dataset: data.identity,
    tools: await fingerprint(__dirname),
    status: 'running',
    modelEvaluation: 'not-run',
    acceptance: 'not-verified',
    host: {
      platform: os.platform(),
      arch: os.arch(),
      logicalCpus: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      availableMemoryBytes: os.freemem(),
      containerLimits: 'not-measured',
      otherWorkloads: 'not-measured',
    },
  };
  try {
    const fromFile = process.env.QUALITY_RUNTIME_ENV_FILE
      ? parseEnv(
          await readFile(process.env.QUALITY_RUNTIME_ENV_FILE, 'utf8'),
        )
      : {};
    // No environment, endpoint URL, headers or key is copied into reports.
    const env = { ...fromFile, ...process.env };
    const manifestBytes = await readFile(
      path.join(root, 'services/reranker/knowbase_reranker/manifest.json'),
    );
    const identities = {};
    for (const [name, key] of [
      ['mineru', 'QUALITY_MINERU_SNAPSHOT'],
      ['bge', 'QUALITY_BGE_SNAPSHOT'],
    ]) {
      if (!env[key]) {
        identities[name] = { status: 'not-measured' };
        continue;
      }
      try {
        const bytes = await readFile(env[key]),
          snapshot = JSON.parse(bytes);
        identities[name] = {
          ...(name === 'mineru'
            ? mineruIdentity(snapshot, data.protocol.identities.mineru)
            : bgeIdentity(
                snapshot,
                JSON.parse(manifestBytes),
                manifestBytes,
              )),
          snapshotSha256: digest(bytes),
        };
      } catch {
        identities[name] = { status: 'invalid-or-drifted' };
      }
    }
    report.preflight = await preflight(data.protocol, env, identities);
    report.status = report.preflight.status;
  } catch {
    report.status = 'failed';
    report.error = 'runtime-check-input-or-configuration-invalid';
  }
  report.finishedAt = new Date().toISOString();
  report.toolsUnchanged =
    report.tools.sha256 === (await fingerprint(__dirname)).sha256;
  if (!report.toolsUnchanged) report.status = 'failed';
  await save('report.json', report);
  return report;
}
if (require.main === module) {
  runPreflight(
    path.resolve(process.argv[2] || 'reports/ingestion-runtime/preflight'),
  )
    .then((r) => {
      console.log(
        JSON.stringify({
          status: r.status,
          checks: r.preflight?.checks.map(({ name, passed, status }) => ({
            name,
            passed,
            status,
          })),
          modelEvaluation: r.modelEvaluation,
        }),
      );
      if (r.status !== 'services-preflight-passed') process.exitCode = 1;
    })
    .catch(() => {
      console.error(
        'Runtime preflight failed; use a new output directory and check inputs',
      );
      process.exitCode = 1;
    });
}
module.exports = { runPreflight };
