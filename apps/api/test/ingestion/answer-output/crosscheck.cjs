const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { parseEnv } = require('node:util');
const { newArchive } = require('../assessment/archive.cjs');
const { root } = require('../assessment/dataset.cjs');
const { load } = require('../runtime.cjs');
const { fingerprint, gitState } = require('../complex-quality/trace.cjs');
const { installTelemetry } = require('../live/telemetry.cjs');
const { frozenCases } = require('./crosscheck-input.cjs');
const { collectGenerations } = require('./collect-generations.cjs');

async function crosscheck(
  output,
  directory = path.join(root, 'benchmarks/answer-output-repairs-v1'),
) {
  const input = await frozenCases(directory);
  const cases = input.cases,
    save = await newArchive(output);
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
    inputSha256: input.sha256,
    inputDirectory: path.relative(root, directory),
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
    await collectGenerations(
      cases,
      async (item) => {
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
        return generation.generate(
          prompts.build(item.question, [context]),
          [context],
        );
      },
      save,
      report,
    );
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
    process.argv[3] ? path.resolve(process.argv[3]) : undefined,
  )
    .then((r) => {
      console.log(
        JSON.stringify({ status: r.status, records: r.records.length }),
      );
      if (r.status === 'blocked-model-service') process.exitCode = 1;
    })
    .catch(() => {
      console.error(
        'Crosscheck failed; inspect the new local report directory',
      );
      process.exitCode = 1;
    });
module.exports = { crosscheck };
