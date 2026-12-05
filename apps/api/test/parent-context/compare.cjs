const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs, parseEnv } = require('node:util');
const assert = require('node:assert/strict');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
const { providerRelay } = require('../model-gateway/provider-relay.cjs');
const { startGateway } = require('../model-gateway/environment.cjs');
const { sha } = require('../vector-migration/quote-coverage-input.cjs');
const { prepare } = require('./input.cjs');
const LEGACY = [
  'legacy-0-artifact-01',
  'legacy-4-artifact-05',
  'legacy-6-artifact-06',
  'legacy-14-rain-08',
];
const ACCEPTANCE = [
  'room-materials',
  'equipment-approval',
  'archive-sensitive',
  'table-limit',
  ...LEGACY,
];
async function planComparison(options) {
  assert.equal(options.model, 'deepseek-flash', 'Only Flash is allowed');
  assert.ok(
    ['development', 'acceptance', 'production-docs'].includes(options.profile),
    'Unknown profile',
  );
  const meter = requestBudget(options);
  const { rows, corpusSha256, prompts } = await prepare(
    options.profile === 'production-docs'
      ? {
          corpus: 'benchmarks/parent-context-production-v1/corpus.json',
          policies: ['child', 'fixed'],
        }
      : { legacy: true },
  );
  const selected =
    options.profile === 'production-docs'
      ? rows
      : rows.filter((row) =>
          options.profile === 'acceptance'
            ? ACCEPTANCE.includes(row.id) && row.policy !== 'dynamic'
            : !row.id.startsWith('legacy-') || LEGACY.includes(row.id),
        );
  const plan = {
    schema: 'm5-model-plan-v1',
    model: options.model,
    profile: options.profile,
    rounds: options.profile === 'acceptance' ? 3 : 1,
    positionsPerRound: selected.length,
    maxCalls: options.maxCalls,
    maxTokens: options.maxTokens,
    corpusSha256,
    rows: selected.map((row) => ({
      id: row.id,
      policy: row.policy,
      promptBytes: row.promptBytes,
      promptSha256: sha(row.prompt),
      contextSha256: sha(JSON.stringify(row.items)),
    })),
    scope:
      'Fixed primary pools; actual generation only. Gold is never included in model inputs.',
  };
  return { meter, selected, prompts, plan };
}
async function run(output, options) {
  const { meter, selected, prompts, plan } = await planComparison(options);
  await fs.mkdir(output, { recursive: false });
  const report = {
    schema: 'm5-context-generation-v1',
    status: 'preview-no-model-calls',
    plan,
    records: [],
  };
  const save = () =>
    fs.writeFile(
      path.join(output, 'report.json'),
      JSON.stringify({ ...report, budget: meter.snapshot() }, null, 2),
      { mode: 0o600 },
    );
  await save();
  if (!options.execute) return report;
  let relay, gateway;
  try {
    const credentials = parseEnv(
      await fs.readFile(options.credentials, 'utf8'),
    );
    relay = await providerRelay({
      baseURL: credentials.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
      apiKey: credentials.DEEPSEEK_API_KEY,
      budget: meter,
      output: path.join(output, 'telemetry.jsonl'),
    });
    gateway = await startGateway({ upstream: relay.baseURL, output });
    const { ConfigService } = apiRequire('@nestjs/config');
    const model = new (load(
      'answer/litellm-chat-model.service.js',
    ).LiteLlmChatModelService)(
      new ConfigService({
        LITELLM_API_KEY: gateway.key,
        LITELLM_BASE_URL: gateway.origin + '/v1',
        LITELLM_MODEL: options.model,
      }),
    );
    const generation = new (load(
      'answer/answer-generation.service.js',
    ).AnswerGenerationService)(model, prompts);
    const { AnswerTelemetry, withAnswerTelemetry } = load(
      'observability/answer-telemetry.js',
    );
    report.status = 'collecting';
    const ids = [...new Set(selected.map((row) => row.id))];
    for (let round = 1; round <= plan.rounds; round++)
      for (const [i, id] of ids.entries()) {
        const group = selected.filter((r) => r.id === id);
        const rotated = (round + i) % 2 ? group : [...group].reverse();
        for (const row of rotated) {
          if (meter.snapshot().stopReason) throw Error('Provider stopped');
          const events = [],
            telemetry = new AnswerTelemetry((e) => events.push(e));
          const started = performance.now();
          const result = await withAnswerTelemetry(telemetry, () =>
            generation.generate(row.prompt, row.items),
          );
          telemetry.finish({ status: 'success' });
          report.records.push({
            id,
            round,
            policy: row.policy,
            expectedStatus: row.expectedStatus,
            promptBytes: row.promptBytes,
            elapsedMs: performance.now() - started,
            contextSha256: sha(JSON.stringify(row.items)),
            items: row.items,
            facts: row.facts,
            result,
            events,
          });
          await save();
          if (meter.snapshot().stopReason) throw Error('Provider stopped');
        }
      }
    report.status = 'collected-requires-semantic-review';
  } catch {
    report.status = 'stopped-no-automatic-continuation';
    process.exitCode = 1;
  } finally {
    await gateway?.close();
    await relay?.close();
    await save();
  }
  return report;
}
if (require.main === module) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: 'boolean', default: false },
      model: { type: 'string' },
      profile: { type: 'string', default: 'development' },
      'credentials-file': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
    },
  });
  if (positionals.length !== 1) throw Error('Expected a new output directory');
  run(path.resolve(positionals[0]), {
    execute: values.execute,
    model: values.model,
    profile: values.profile,
    credentials: values['credentials-file'],
    maxCalls: Number(values['max-calls']),
    maxTokens: Number(values['max-tokens']),
  })
    .then((r) =>
      console.log(
        JSON.stringify({ status: r.status, positions: r.records.length }),
      ),
    )
    .catch(() => {
      console.error('Parent context comparison failed before execution');
      process.exitCode = 1;
    });
}
module.exports = { run, planComparison, ACCEPTANCE };
