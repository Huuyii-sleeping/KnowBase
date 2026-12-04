// Fixed-context generation comparison only: no BGE, databases or embedding calls.
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs, parseEnv } = require('node:util');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  requireFlash,
} = require('../ingestion/answer-output/evaluation-model.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
const { fullchainTransport } = require('./fullchain-transport.cjs');
const {
  frozenContexts,
  readInputs,
  sha,
} = require('./quote-coverage-input.cjs');
async function run(output, options) {
  requireFlash(options.model);
  const meter = requestBudget(options);
  const inputs = await readInputs(
    options.input,
    options.corpus,
    options.baseline,
  );
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const cases = frozenContexts(
    inputs.report,
    inputs.corpus,
    prompts,
    options.caseIds,
  );
  await fs.mkdir(output, { recursive: false });
  const report = {
    schema: 'quote-coverage-paired-v1',
    status: options.execute ? 'initializing' : 'preview-no-model-calls',
    plan: {
      model: options.model,
      cases: options.caseIds,
      repeats: 1,
      variants: ['baseline', 'candidate'],
      positions: cases.length * 2,
      maxCalls: options.maxCalls,
      maxTokens: options.maxTokens,
      inputSha256: inputs.inputSha256,
      corpusSha256: inputs.corpusSha256,
      promptSourceSha256: sha(
        await fs.readFile(
          'apps/api/src/modules/answer/answer-prompt.service.ts',
        ),
      ),
      promptCompiledSha256: sha(
        await fs.readFile(
          'apps/api/dist/src/modules/answer/answer-prompt.service.js',
        ),
      ),
      contexts: cases.map((c) => ({
        id: c.id,
        sha256: c.contextSha256,
        baselineBytes: Buffer.byteLength(c.baseline),
        candidateBytes: Buffer.byteLength(c.candidate),
      })),
      scope:
        'Single-round paired development comparison of captured authorized synthetic contexts. Same context and reference date, only appended instruction differs. Semantic review required; not full HTTP acceptance.',
    },
    records: [],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, 'report.json'),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
  await fs.writeFile(
    path.join(output, 'plan.json'),
    JSON.stringify(report.plan, null, 2),
    { flag: 'wx', mode: 0o600 },
  );
  await save(); // Fail before sending if output cannot be archived.
  const original = globalThis.fetch;
  try {
    if (!options.execute) return report;
    const credentials = parseEnv(
      await fs.readFile(options.credentials, 'utf8'),
    );
    const baseURL = credentials.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
    const { ConfigService } = apiRequire('@nestjs/config');
    const model = new (load(
      'answer/deepseek-chat-model.service.js',
    ).DeepSeekChatModelService)(
      new ConfigService({
        DEEPSEEK_API_KEY: credentials.DEEPSEEK_API_KEY,
        DEEPSEEK_BASE_URL: baseURL,
        DEEPSEEK_MODEL: options.model,
      }),
    );
    const generation = new (load(
      'answer/answer-generation.service.js',
    ).AnswerGenerationService)(model, prompts);
    globalThis.fetch = fullchainTransport({
      baseURL,
      bgeOrigin: 'http://unused.invalid',
      localOrigin: 'http://unused.invalid',
      budget: meter,
      output: path.join(output, 'telemetry.jsonl'),
      fetcher: original,
    });
    report.status = 'collecting';
    for (const [index, item] of cases.entries()) {
      for (const variant of index % 2
        ? ['candidate', 'baseline']
        : ['baseline', 'candidate']) {
        if (meter.snapshot().stopReason) throw Error('Evaluation stopped');
        const result = await generation.generate(item[variant], item.items);
        report.records.push({
          id: item.id,
          variant,
          contextSha256: item.contextSha256,
          result,
        });
        report.budget = meter.snapshot();
        await save();
        if (meter.snapshot().stopReason) throw Error('Evaluation stopped');
      }
    }
    report.status = 'collected-requires-semantic-review';
  } catch {
    report.status = 'stopped-no-automatic-continuation';
    process.exitCode = 1;
  } finally {
    globalThis.fetch = original;
    report.budget = meter.snapshot();
    await save();
    console.log(
      JSON.stringify({
        status: report.status,
        records: report.records.length,
        budget: report.budget,
      }),
    );
  }
  return report;
}
if (require.main === module) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: 'boolean', default: false },
      model: { type: 'string' },
      input: { type: 'string' },
      corpus: { type: 'string' },
      baseline: { type: 'string' },
      cases: { type: 'string' },
      'credentials-file': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
    },
  });
  if (positionals.length !== 1) throw Error('Expected a new output directory');
  run(path.resolve(positionals[0]), {
    execute: values.execute,
    model: values.model,
    input: values.input,
    corpus: values.corpus,
    baseline: values.baseline,
    caseIds: values.cases?.split(','),
    credentials: values['credentials-file'],
    maxCalls: Number(values['max-calls']),
    maxTokens: Number(values['max-tokens']),
  }).catch(() => {
    console.error('Comparison setup failed; no automatic continuation');
    process.exitCode = 1;
  });
}
module.exports = { run };
