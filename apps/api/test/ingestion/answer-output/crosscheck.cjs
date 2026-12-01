const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { parseEnv } = require('node:util');
const { newArchive } = require('../assessment/archive.cjs');
const { root } = require('../assessment/dataset.cjs');
const { load } = require('../runtime.cjs');
const { fingerprint, gitState } = require('../complex-quality/trace.cjs');
const { frozenCases } = require('./crosscheck-input.cjs');
const { collectGenerations } = require('./collect-generations.cjs');
const { evaluationPlan, cliOptions } = require('./evaluation-plan.cjs');
const { requestBudget } = require('./request-budget.cjs');
const { evaluationTransport } = require('./evaluation-transport.cjs');

function context(item) {
  return {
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
}

async function crosscheck(
  output,
  directory = path.join(root, 'benchmarks/answer-output-repairs-v1'),
  options = {},
) {
  const input = await frozenCases(directory);
  const plan = evaluationPlan(input.cases, options);
  const cases = input.cases.filter((item) =>
    plan.caseIds.includes(item.id),
  );
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const promptBytes = cases.map((item) => {
    const prompt = prompts.build(item.question, [context(item)]);
    return {
      id: item.id,
      initial: Buffer.byteLength(prompt),
      repair: Buffer.byteLength(prompts.repair(prompt)),
    };
  });
  const save = await newArchive(output);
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
    tools: await fingerprint(__dirname),
    plan,
    promptBytes,
    scope:
      'Fixed authorized synthetic contexts. No parsing/indexing/retrieval; gold excluded from prompt. Development runs are not acceptance.',
    status: plan.execute ? 'initializing' : 'plan-only-no-model-calls',
    records: [],
  };
  await save('plan.json', { ...plan, promptBytes });
  const original = globalThis.fetch;
  let meter;
  try {
    if (!plan.execute) return report;
    const credentials = parseEnv(
      await readFile(process.env.QUALITY_RUNTIME_ENV_FILE, 'utf8'),
    );
    const baseURL =
      credentials.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
    // Explicit plan model, never silently replace Flash with the production Pro default.
    const { ConfigService } = require('@nestjs/config');
    const config = new ConfigService({
      DEEPSEEK_API_KEY: credentials.DEEPSEEK_API_KEY,
      DEEPSEEK_BASE_URL: baseURL,
      DEEPSEEK_MODEL: plan.model,
    });
    const model = new (load(
      'answer/deepseek-chat-model.service.js',
    ).DeepSeekChatModelService)(config);
    const generation = new (load(
      'answer/answer-generation.service.js',
    ).AnswerGenerationService)(model, prompts);
    meter = requestBudget(plan);
    globalThis.fetch = evaluationTransport({
      baseURL,
      budget: meter,
      output: path.join(output, 'telemetry.jsonl'),
      fetcher: original,
    });
    await collectGenerations(
      cases,
      async (item) => {
        const items = [context(item)];
        return generation.generate(
          prompts.build(item.question, items),
          items,
        );
      },
      save,
      report,
      {
        repeats: plan.repeats,
        stopped: () => meter.snapshot().stopReason,
      },
    );
  } catch {
    report.status = 'failed-evaluation-setup-or-archive';
    // Do not copy errors containing environment values, URLs or credentials.
  } finally {
    globalThis.fetch = original;
    report.budget = meter?.snapshot() || { calls: 0, observedTokens: 0 };
    report.finishedAt = new Date().toISOString();
    await save('report.json', report);
  }
  return report;
}
if (require.main === module) {
  (async () => {
    const { output, directory, options } = cliOptions(
      process.argv.slice(2),
    );
    if (!output) throw Error('NEW_OUTPUT is required');
    const report = await crosscheck(
      path.resolve(output),
      directory ? path.resolve(directory) : undefined,
      options,
    );
    console.log(
      JSON.stringify({
        status: report.status,
        plan: report.plan,
        budget: report.budget,
        records: report.records.length,
      }),
    );
    if (
      ![
        'plan-only-no-model-calls',
        'collected-requires-semantic-review',
      ].includes(report.status)
    )
      process.exitCode = 1;
  })().catch(() => {
    console.error(
      'Evaluation failed. Supply NEW_OUTPUT, explicit --model, valid profile/budgets and frozen input; inspect the new local archive if created.',
    );
    process.exitCode = 1;
  });
}
module.exports = { crosscheck };
