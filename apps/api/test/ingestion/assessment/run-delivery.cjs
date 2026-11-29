const path = require('node:path');
const { ConfigService } = require('@nestjs/config');
const { dataset, root } = require('./dataset.cjs');
const { newArchive } = require('./archive.cjs');
const { deliveryScore } = require('./evidence.cjs');
const { parserRuntime, load } = require('../runtime.cjs');
const { fingerprint, gitState } = require('../complex-quality/trace.cjs');

async function runDelivery(output) {
  const data = await dataset();
  const save = await newArchive(output);
  const report = {
    schema: 'ingestion-quality-delivery-v1',
    createdAt: new Date().toISOString(),
    git: gitState(),
    dataset: data.identity,
    source: await fingerprint(path.join(root, 'apps/api/src')),
    compiled: await fingerprint(path.join(root, 'apps/api/dist/src')),
    tools: await fingerprint(__dirname),
    scope:
      'Frozen synthetic Markdown through production FileParserService and structured chunker. No persistence, OCR, retrieval or model inference. Gold enters scorer only.',
    status: 'running',
    deliveries: [],
    modelEvaluation: 'not-run',
    storageAcceptance: 'not-verified',
  };
  const { parser } = parserRuntime(data.protocol.configuration);
  const { MarkdownChunkerService } = load(
    'pipeline/chunk/markdown-chunker.service.js',
  );
  const chunker = new MarkdownChunkerService(
    new ConfigService(data.protocol.configuration),
  );
  try {
    for (const doc of data.documents) {
      const row = { id: doc.id, inputSha256: doc.sha256 };
      try {
        const started = performance.now();
        row.parsed = await parser.parse(doc.bytes, doc.file, doc.id);
        row.chunks = await chunker.splitStructured(
          row.parsed.markdown,
          row.parsed.sections,
        );
        row.elapsedMs = performance.now() - started;
      } catch (error) {
        row.error = error.message;
      }
      report.deliveries.push(row);
    }
    report.score = deliveryScore(
      data.documents,
      data.questions,
      report.deliveries,
    );
    report.strategy = chunker.strategy;
    report.byteStable =
      report.tools.sha256 === (await fingerprint(__dirname)).sha256 &&
      report.compiled.sha256 ===
        (await fingerprint(path.join(root, 'apps/api/dist/src'))).sha256 &&
      report.source.sha256 ===
        (await fingerprint(path.join(root, 'apps/api/src'))).sha256;
    // Question gates are evaluated separately and cannot be inferred from delivery.
    report.status =
      report.score.passed && report.byteStable
        ? 'delivery-passed'
        : 'failed';
    const records = [];
    report.notRunAssessment = {
      schema: 'ingestion-quality-observations-v1',
      dataset: data.identity,
      origin: 'actual-http',
      records,
    };
    report.artifacts = {
      delivery: await save('delivery.json', report.deliveries),
      observations: await save(
        'observations.json',
        report.notRunAssessment,
      ),
    };
    delete report.notRunAssessment;
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
  }
  await save('report.json', report);
  return report;
}
if (require.main === module) {
  runDelivery(
    path.resolve(
      process.argv[2] || 'reports/ingestion-assessment/delivery',
    ),
  )
    .then((r) => {
      console.log(
        JSON.stringify({
          status: r.status,
          documents: r.deliveries.length,
          expected: r.score?.expected,
          parsed: r.score?.parsed,
          sourceMatched: r.score?.sourceMatched,
          modelEvaluation: r.modelEvaluation,
        }),
      );
      if (r.status !== 'delivery-passed') process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
module.exports = { runDelivery };
