const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs, parseEnv } = require('node:util');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
const { providerRelay } = require('./provider-relay.cjs');
const { startGateway } = require('./environment.cjs');
const { prepareComparison, CASE_IDS } = require('./compare-input.cjs');
async function run(output, options) {
  const { plan, cases, prompts, startRound } = await prepareComparison(options);
  const meter = requestBudget(options);
  await fs.mkdir(output, { recursive: false });
  const report = {
    schema: 'm3-gateway-paired-v1',
    status: options.execute ? 'initializing' : 'preview-no-model-calls',
    plan,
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
  await save();
  let relay, gateway;
  try {
    if (!options.execute) return report;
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
    const config = new ConfigService({
      DEEPSEEK_API_KEY: 'local-relay-only',
      DEEPSEEK_BASE_URL: relay.baseURL,
      DEEPSEEK_MODEL: options.model,
      LITELLM_API_KEY: gateway.key,
      LITELLM_BASE_URL: gateway.origin + '/v1',
      LITELLM_MODEL: options.model,
    });
    const models = {
      direct: new (load(
        'answer/deepseek-chat-model.service.js',
      ).DeepSeekChatModelService)(config),
      gateway: new (load(
        'answer/litellm-chat-model.service.js',
      ).LiteLlmChatModelService)(config),
    };
    const { AnswerGenerationService } = load(
      'answer/answer-generation.service.js',
    );
    const { AnswerTelemetry, withAnswerTelemetry } = load(
      'observability/answer-telemetry.js',
    );
    report.status = 'collecting';
    for (let round = startRound; round <= options.rounds; round++)
      for (const [i, item] of cases.entries()) {
        for (const variant of (i + round) % 2
          ? ['direct', 'gateway']
          : ['gateway', 'direct']) {
          if (meter.snapshot().stopReason)
            throw Error('Provider guard stopped');
          const events = [],
            telemetry = new AnswerTelemetry((e) => events.push(e)),
            started = performance.now();
          const result = await withAnswerTelemetry(telemetry, () =>
            new AnswerGenerationService(models[variant], prompts).generate(
              item.prompt,
              item.items,
            ),
          );
          telemetry.finish({ status: 'success' });
          report.records.push({
            round,
            id: item.id,
            variant,
            contextSha256: item.contextSha256,
            elapsedMs: performance.now() - started,
            result,
            events,
          });
          report.budget = meter.snapshot();
          await save();
          if (meter.snapshot().stopReason)
            throw Error('Provider guard stopped');
        }
      }
    report.status = 'collected-requires-semantic-review';
  } catch {
    report.status = 'stopped-no-automatic-continuation';
    process.exitCode = 1;
  } finally {
    await gateway?.close();
    await relay?.close();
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
      rounds: { type: 'string', default: '1' },
      'start-round': { type: 'string', default: '1' },
      previous: { type: 'string' },
      'credentials-file': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
    },
  });
  if (positionals.length !== 1) throw Error('Expected a new output directory');
  run(path.resolve(positionals[0]), {
    execute: values.execute,
    model: values.model,
    rounds: Number(values.rounds),
    startRound: Number(values['start-round']),
    previous: values.previous,
    credentials: values['credentials-file'],
    maxCalls: Number(values['max-calls']),
    maxTokens: Number(values['max-tokens']),
  }).catch(() => {
    console.error('Gateway comparison setup failed; no automatic continuation');
    process.exitCode = 1;
  });
}
module.exports = { run, CASE_IDS };
