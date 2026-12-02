// Explicit offline entry point; production Nest providers never import it.
const fs = require('node:fs/promises');
const { openShadow, validateConfig } = require('./shadow-runtime.cjs');
const { compareQuery } = require('./shadow-compare.cjs');
async function main(argv) {
  const execute = argv.includes('--execute');
  const flags = argv.filter((arg) => arg !== '--execute');
  if (flags.length !== 2)
    throw new Error(
      'Usage: node tools/modernization/run-m1.cjs CONFIG.json REPORT.json [--execute]',
    );
  const config = validateConfig(
    JSON.parse(await fs.readFile(flags[0], 'utf8')),
  );
  const plan = {
    mode: execute ? 'execute' : 'preview',
    runId: config.runId,
    collection: config.collection,
    spaceId: config.spaceId,
    dimensions: config.dimensions,
    documents: config.documentIds.length,
    queries: (config.queries ?? []).length,
    productionBackend: 'elasticsearch',
    paidModelCalls: 0,
  };
  // Exclusive report prevents accidental overwrite and validates output before writes.
  const output = await fs.open(flags[1], 'wx', 0o600);
  let runtime;
  const report = { plan, documents: [], comparisons: [] };
  try {
    if (!execute) return;
    runtime = await openShadow(config);
    await runtime.target.initialize();
    const snapshots = await runtime.sources.visible(
      runtime.user,
      config.documentIds,
    );
    if (snapshots.length !== config.documentIds.length)
      throw new Error(
        'Explicit source scope contains inaccessible or inactive documents',
      );
    for (const snapshot of snapshots) {
      const state = await runtime.backfill.backfill(
        config.runId,
        runtime.user,
        snapshot,
      );
      report.documents.push({ ...snapshot, state });
      await output.truncate(0);
      await output.write(JSON.stringify(report, null, 2), 0, 'utf8');
      if (state !== 'ready')
        throw new Error('Source changed during shadow backfill');
    }
    for (const input of config.queries ?? []) {
      if (
        input.spaceId !== config.spaceId ||
        !Number.isSafeInteger(input.topK) ||
        input.topK < 1 ||
        input.topK > 100
      )
        throw new Error('Query space or candidate budget mismatch');
      const paired = await compareQuery(runtime, input.vector, input.topK);
      // Default report contains identities/scores, never full private text or credentials.
      for (const name of ['elasticsearch', 'milvus'])
        paired[name] = paired[name].map(({ content, ...hit }) => hit);
      report.comparisons.push({ queryId: input.id, ...paired });
    }
  } catch (error) {
    report.error = 'shadow-run-failed';
    process.exitCode = 1;
  } finally {
    try {
      await output.truncate(0);
      await output.write(JSON.stringify(report, null, 2), 0, 'utf8');
    } finally {
      await Promise.allSettled([output.close(), runtime?.close()]);
    }
    console.log(
      JSON.stringify({
        ...plan,
        ready: report.documents.filter((d) => d.state === 'ready').length,
        comparisons: report.comparisons.length,
        error: report.error ?? null,
      }),
    );
  }
}
if (require.main === module)
  main(process.argv.slice(2)).catch(() => {
    console.error(
      'Invalid M1 invocation; check explicit config, ledger and report path',
    );
    process.exitCode = 1;
  });
module.exports = { main };
