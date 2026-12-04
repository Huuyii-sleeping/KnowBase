const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs, parseEnv } = require('node:util');
const { VectorEnvironment, runtime } = require('./environment.cjs');
const {
  apiRequire,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { inputPlan } = require('./fullchain-plan.cjs');
const { seedFullchain } = require('./fullchain-seed.cjs');
const { answerHttp } = require('./fullchain-http.cjs');
const { fullchainTransport } = require('./fullchain-transport.cjs');
const {
  requestBudget,
} = require('../ingestion/answer-output/request-budget.cjs');
async function run(output, options) {
  const { vectors, plan } = await inputPlan(options);
  await fs.mkdir(output, { recursive: false });
  const report = {
    schema: 'm2-fullchain-acceptance-v1',
    plan,
    status: options.execute ? 'initializing' : 'preview-no-model-calls',
    records: [],
  };
  const save = async () =>
    fs.writeFile(
      path.join(output, 'report.json'),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
  await fs.writeFile(
    path.join(output, 'plan.json'),
    JSON.stringify(plan, null, 2),
    { flag: 'wx', mode: 0o600 },
  );
  const original = globalThis.fetch;
  let r, http, meter, env;
  try {
    if (!options.execute) return report;
    // Health is free. Real BGE is mandatory; a rule/cooldown fallback invalidates this acceptance.
    const bgeOrigin = 'http://127.0.0.1:18081';
    const health = await (
      await original(bgeOrigin + '/health', {
        signal: AbortSignal.timeout(5000),
      })
    ).json();
    if (!health.ready || health.model !== 'BAAI/bge-reranker-v2-m3')
      throw Error('BGE model not ready');
    const credentials = parseEnv(await fs.readFile(options.envFile, 'utf8'));
    const baseURL = credentials.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
    const { ConfigService } = apiRequire('@nestjs/config');
    const config = new ConfigService({
      DEEPSEEK_API_KEY: credentials.DEEPSEEK_API_KEY,
      DEEPSEEK_BASE_URL: baseURL,
      DEEPSEEK_MODEL: plan.model,
      RAG_RERANKER: 'bge',
      BGE_RERANK_URL: bgeOrigin,
      LANGFUSE_ENABLED: false,
    });
    env = new VectorEnvironment();
    env.project = `knowbase-m2-real-${process.pid}`;
    const endpoints = await env.start();
    r = await runtime(endpoints, vectors.spaceId, 768);
    const { user, target } = await seedFullchain(r, vectors);
    http = await answerHttp(r, vectors, config, user);
    meter = requestBudget(plan);
    globalThis.fetch = fullchainTransport({
      baseURL,
      bgeOrigin,
      localOrigin: http.origin,
      budget: meter,
      output: path.join(output, 'model-telemetry.jsonl'),
      fetcher: original,
    });
    report.bge = health;
    report.status = 'collecting';
    for (let round = 1; round <= 3; round++) {
      for (let index = 0; index < vectors.queries.length; index++) {
        const item =
          vectors.queries[(index + (round - 1) * 11) % vectors.queries.length];
        const backends =
          (round + index) % 2
            ? ['elasticsearch', 'milvus']
            : ['milvus', 'elasticsearch'];
        for (const backend of backends) {
          if (meter.snapshot().stopReason) throw Error('Budget stopped');
          await r.switches.switch(user.id, target.name, backend);
          const result = await http.request(item.question);
          const record = {
            round,
            backend,
            queryId: item.id,
            expectedStatus: item.status,
            kind: item.kind,
            ...result,
          };
          report.records.push(record);
          report.budget = meter.snapshot();
          await save();
          if (meter.snapshot().stopReason) throw Error('Budget stopped');
          if (result.httpStatus !== 201) throw Error('HTTP answer failed');
          if (!result.trace?.bge || !result.trace.bgeSelected)
            throw Error('BGE fallback; acceptance must stop');
          if (!result.trace.generation) throw Error('Missing generation trace');
        }
      }
      console.log(
        JSON.stringify({
          round,
          positions: report.records.length,
          budget: meter.snapshot(),
        }),
      );
    }
    report.status = 'collected-requires-semantic-review';
  } catch (error) {
    report.error = { name: error?.name || 'Error', code: error?.code || null };
    report.status = meter?.snapshot().stopReason
      ? 'stopped-budget-or-model'
      : 'stopped-service-or-evaluation';
    process.exitCode = 1;
  } finally {
    globalThis.fetch = original;
    report.budget = meter?.snapshot() || { calls: 0, observedTokens: 0 };
    try {
      await http?.close();
      await r?.close();
    } finally {
      if (env) {
        await env.close();
        report.environmentRemoved = true;
      }
      await save();
    }
    console.log(
      JSON.stringify({
        status: report.status,
        positions: report.records.length,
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
      profile: { type: 'string', default: 'acceptance' },
      vectors: { type: 'string' },
      'credentials-file': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-tokens': { type: 'string' },
    },
  });
  if (positionals.length !== 1) throw Error('Expected a new report directory');
  run(path.resolve(positionals[0]), {
    execute: values.execute,
    model: values.model,
    profile: values.profile,
    vectors: values.vectors,
    envFile: values['credentials-file'],
    maxCalls: Number(values['max-calls']),
    maxTokens: Number(values['max-tokens']),
  }).catch(() => {
    console.error(
      'Fullchain setup failed; inspect local report; no automatic continuation',
    );
    process.exitCode = 1;
  });
}
module.exports = { run };
