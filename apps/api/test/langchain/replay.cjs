// Offline replay of frozen inputs/outputs; all SDK requests terminate locally.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { replayRetrieval } = require('./replay-retrieval.cjs');
const { replaySdk } = require('./replay-sdk.cjs');
const { sha } = require('../vector-migration/quote-coverage-input.cjs');
async function replay(output) {
  const sources = [
    'docs/baselines/modernization-m2-fullchain-2026-12-03.json',
    'docs/baselines/modernization-m3-2026-12-04.json',
  ];
  const [m2, m3] = await Promise.all(
    sources.map(async (p) => JSON.parse(await fs.readFile(p))),
  );
  const oldBytes = await fs.readFile(
    'reports/modernization-m2/fullchain-acceptance/report.json',
  );
  assert.equal(sha(oldBytes), m2.rawReportSha256);
  const old = JSON.parse(oldBytes);
  const corpus = JSON.parse(
    await fs.readFile('benchmarks/rag-modernization-v1/legacy32.json'),
  );
  const batches = [];
  for (const batch of m3.batches) {
    const bytes = await fs.readFile(batch.path);
    assert.equal(sha(bytes), batch.sha256);
    const data = JSON.parse(bytes);
    const telemetryBytes = await fs.readFile(
      path.join(path.dirname(batch.path), 'telemetry.jsonl'),
    );
    assert.equal(sha(telemetryBytes), batch.telemetrySha256);
    const logs = telemetryBytes
      .toString()
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((x) => x.response?.usage);
    assert.equal(logs.length, data.records.length);
    batches.push({ name: batch.name, data, logs });
  }
  await fs.mkdir(output, { recursive: false });
  const rows = await replayRetrieval(old.records, corpus);
  const { rows: sdkRows, requestCount } = await replaySdk(batches, old.records);
  const report = {
    schema: 'm4-offline-replay-v1',
    status: 'passed',
    modelCalls: 0,
    localSdkRequests: requestCount,
    retrievalPositions: rows.length,
    sdkPositions: sdkRows.length,
    rows,
    sdkRows,
    scope:
      'Exact metadata, context, prompt and citation parity plus actual upgraded SDK over saved model outputs; not new inference or semantic improvement.',
  };
  await fs.writeFile(
    path.join(output, 'report.json'),
    JSON.stringify(report, null, 2),
  );
  return report;
}
if (require.main === module)
  replay(path.resolve(process.argv[2]))
    .then((r) =>
      console.log(
        JSON.stringify({
          status: r.status,
          retrieval: r.retrievalPositions,
          sdk: r.sdkPositions,
          paidCalls: 0,
        }),
      ),
    )
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
module.exports = { replay };
