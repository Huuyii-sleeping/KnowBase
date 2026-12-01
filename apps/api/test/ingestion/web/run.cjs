const path = require('node:path');
const { mkdir, writeFile } = require('node:fs/promises');
const { preflight, readiness } = require('./preflight.cjs');
const {
  AcceptanceEnvironment,
  root,
} = require('../acceptance/environment.cjs');
const { actorsFor, rejectWithoutPersistence } = require('./rejection.cjs');
const { runScenario } = require('../acceptance/scenario.cjs');
const { runtimeIdentity } = require('../acceptance/runtime.cjs');
const { fingerprint, gitState } = require('../complex-quality/trace.cjs');
async function run() {
  const output = path.resolve(
    process.env.WEB_ACCEPTANCE_OUTPUT || 'reports/ingestion-web/recheck',
  );
  await mkdir(path.dirname(output), { recursive: true });
  await mkdir(output, { recursive: false });
  const report = {
    schema: 'ingestion-web-acceptance-v1',
    createdAt: new Date().toISOString(),
    git: gitState(),
    source: await fingerprint(path.join(root, 'apps/api/src')),
    compiled: await fingerprint(path.join(root, 'apps/api/dist/src')),
    tools: await fingerprint(__dirname),
    scope:
      'Real DNS and production capture; negative HTTP persistence checks use six isolated services. Positive lifecycle requires real MinerU/Ollama and public DNS. No DNS overrides or security policy weakening.',
    status: 'running',
    preflight: [],
    rejections: [],
    lifecycle: [],
    events: [],
  };
  const save = () =>
    writeFile(
      path.join(output, 'report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
  const env = new AcceptanceEnvironment();
  env.events = report.events;
  env.applicationEnvironment = { RAG_RERANKER: 'rule' };
  let failed = false;
  try {
    for (const url of [
      'https://example.com/',
      'https://www.iana.org/help/example-domains',
    ]) {
      report.preflight.push(await preflight(url));
      await save();
    }
    report.network = readiness(report.preflight);
    await env.start(output);
    const actors = await actorsFor(env);
    for (const url of [
      'http://127.0.0.1/',
      'http://169.254.169.254/',
      'http://198.18.0.118/',
      'file:///etc/passwd',
      'http://example.com:8080/',
    ])
      report.rejections.push(
        await rejectWithoutPersistence(env, actors.owner, url),
      );
    // Repeat the exact blocked public input via HTTP, not a fabricated snapshot upload.
    for (const item of report.preflight.filter((entry) =>
      entry.status.startsWith('blocked_'),
    ))
      report.rejections.push(
        await rejectWithoutPersistence(env, actors.owner, item.url),
      );
    await save();
    if (report.network !== 'ready_for_lifecycle') {
      report.status = report.network;
      report.remaining = [
        'normal-public-DNS lifecycle',
        'public redirect lifecycle',
        'empty/non-UTF8/oversize capture persistence negatives on a controlled public origin',
      ];
      failed = true;
    } else {
      report.runtime = await runtimeIdentity();
      report.lifecycle.push(
        await runScenario(env, actors, {
          id: 'web-example-domain',
          url: 'https://example.com/',
          name: 'example.websnapshot',
          facts: ['Example Domain'],
        }),
      );
      report.status = 'partial_public_validation';
      report.remaining = [
        'controlled public redirect and response-format/size negative origin',
      ];
      failed = true;
    }
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
    failed = true;
  } finally {
    try {
      await env.close();
      report.isolatedServicesRemoved = true;
    } catch (error) {
      report.status = 'failed';
      report.cleanupError = error.message;
      failed = true;
    } finally {
      await save();
    }
  }
  if (failed) process.exitCode = 1;
  console.log(
    JSON.stringify({
      status: report.status,
      network: report.network,
      rejections: report.rejections.length,
      lifecycle: report.lifecycle.length,
    }),
  );
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
