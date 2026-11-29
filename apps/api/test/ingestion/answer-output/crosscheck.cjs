const path = require('node:path');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { parseEnv } = require('node:util');
const { newArchive } = require('../assessment/archive.cjs');
const { digest } = require('../protocol/validate.cjs');
const { root } = require('../assessment/dataset.cjs');
const { load } = require('../runtime.cjs');
const { fingerprint, gitState } = require('../complex-quality/trace.cjs');
const { installTelemetry } = require('../live/telemetry.cjs');

async function crosscheck(output) {
  const bytes = await readFile(
    path.join(root, 'benchmarks/answer-output-repairs-v1/cases.json'),
  );
  const cases = JSON.parse(bytes).cases,
    save = await newArchive(output);
  const frozen = JSON.parse(
    await readFile(
      path.join(root, 'benchmarks/answer-output-repairs-v1/freeze.json'),
    ),
  );
  assert.equal(
    digest(bytes),
    frozen.casesSha256,
    'Crosscheck input changed after freeze',
  );
  const credentials = parseEnv(
    await readFile(process.env.QUALITY_RUNTIME_ENV_FILE, 'utf8'),
  );
  const { ConfigService } = require('@nestjs/config');
  const config = new ConfigService({
    DEEPSEEK_API_KEY: credentials.DEEPSEEK_API_KEY,
    DEEPSEEK_BASE_URL: credentials.DEEPSEEK_BASE_URL,
    DEEPSEEK_MODEL: 'deepseek-v4-pro',
  });
  const original = globalThis.fetch;
  const trace = installTelemetry({
    Hybrid: load('retrieval/rerank/hybrid-rerank.service.js')
      .HybridRerankService,
    Bge: load('retrieval/rerank/bge-http.service.js').BgeHttpService,
    answerOrigin: new URL(
      credentials.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
    ).origin,
    output: path.join(output, 'telemetry.jsonl'),
  });
  globalThis.fetch = trace.fetch;
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const model = new (load(
    'answer/deepseek-chat-model.service.js',
  ).DeepSeekChatModelService)(config);
  const generation = new (load(
    'answer/answer-generation.service.js',
  ).AnswerGenerationService)(model, prompts);
  const report = {
    schema: 'answer-completeness-crosscheck-report-v1',
    at: new Date().toISOString(),
    git: gitState(),
    inputSha256: digest(bytes),
    source: await fingerprint(
      path.join(root, 'apps/api/src/modules/answer'),
    ),
    compiled: await fingerprint(
      path.join(root, 'apps/api/dist/src/modules/answer'),
    ),
    scope:
      'Fixed authorized synthetic contexts with real model. No parsing/indexing/retrieval; gold excluded from prompt.',
    records: [],
  };
  try {
    for (let repeat = 1; repeat <= 3; repeat++)
      for (const item of cases) {
        const context = {
          documentId: item.id,
          chunkId: item.id,
          chunkIndex: 0,
          title: item.id,
          content: item.source,
          category: null,
          team: 'quality',
          tags: [],
          score: 1,
          keywordScore: 1,
          semanticScore: null,
          sources: ['keyword'],
          rerankScore: 1,
        };
        let record = { id: item.id, repeat };
        try {
          const result = await generation.generate(
            prompts.build(item.question, [context]),
            [context],
          );
          record = { ...record, status: 'ok', result };
        } catch {
          record = {
            ...record,
            status: 'error',
            error: 'model-or-generation-failed',
          };
        }
        await save(`r${repeat}-${item.id}.json`, record);
        report.records.push(record);
      }
    report.status = 'collected-requires-semantic-review';
  } finally {
    globalThis.fetch = original;
    report.finishedAt = new Date().toISOString();
    await save('report.json', report);
  }
  return report;
}
if (require.main === module)
  crosscheck(
    path.resolve(
      process.argv[2] || 'reports/answer-output-repairs/crosscheck',
    ),
  )
    .then((r) =>
      console.log(
        JSON.stringify({ status: r.status, records: r.records.length }),
      ),
    )
    .catch(() => {
      console.error(
        'Crosscheck failed; inspect the new local report directory',
      );
      process.exitCode = 1;
    });
module.exports = { crosscheck };
