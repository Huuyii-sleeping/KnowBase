const fs = require('node:fs/promises');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  requireFlash,
} = require('../ingestion/answer-output/evaluation-model.cjs');
const {
  readInputs,
  sha,
} = require('../vector-migration/quote-coverage-input.cjs');
const CASE_IDS = [
  'artifact-03',
  'ferment-03',
  'rain-01',
  'seed-03',
  'audio-05',
  'artifact-06',
  'solar-08',
  'tactile-03',
];
function assertPreviousRound(old, model) {
  if (
    old.status !== 'stopped-no-automatic-continuation' ||
    old.records.length !== 16 ||
    old.records.some((r) => r.round !== 1) ||
    old.plan.model !== model ||
    JSON.stringify(old.plan.cases) !== JSON.stringify(CASE_IDS)
  )
    throw Error(
      'Previous archive does not contain exactly the complete first round',
    );
  for (const id of CASE_IDS)
    for (const variant of ['direct', 'gateway'])
      if (
        old.records.filter((r) => r.id === id && r.variant === variant)
          .length !== 1
      )
        throw Error('Previous first round is not a complete paired archive');
}
async function prepareComparison(options) {
  requireFlash(options.model);
  if (![1, 3].includes(options.rounds))
    throw Error('Expected one development round or three final rounds');
  const startRound = options.startRound ?? 1;
  if (![1, 2].includes(startRound) || startRound > options.rounds)
    throw Error('Invalid explicit continuation round');
  let previous;
  if (startRound !== 1) {
    const bytes = await fs.readFile(options.previous);
    previous = {
      path: options.previous,
      sha256: sha(bytes),
      report: JSON.parse(bytes),
    };
    assertPreviousRound(previous.report, options.model);
  }
  const input = await readInputs(
    'reports/modernization-m2/fullchain-acceptance/report.json',
    'benchmarks/rag-modernization-v1/legacy32.json',
    'docs/baselines/modernization-m2-fullchain-2026-12-03.json',
  );
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const cases = CASE_IDS.map((id) => {
    const item = input.corpus.cases.find((c) => c.id === id);
    const record = input.report.records.find(
      (r) => r.queryId === id && r.round === 1 && r.trace.bgeSelected,
    );
    if (!item || !record) throw Error('Missing frozen context');
    const items = record.trace.context.items;
    return {
      id,
      items,
      prompt: prompts.build(item.question, items),
      contextSha256: sha(JSON.stringify(items)),
    };
  });
  const plan = {
    model: options.model,
    cases: CASE_IDS,
    rounds: options.rounds,
    startRound,
    positions: CASE_IDS.length * (options.rounds - startRound + 1) * 2,
    maxCalls: options.maxCalls,
    maxTokens: options.maxTokens,
    inputSha256: input.inputSha256,
    corpusSha256: input.corpusSha256,
    gatewayVersion: '1.112.0',
    gatewayConfigSha256: sha(
      await fs.readFile('services/model-gateway/config.json'),
    ),
    promptSourceSha256: sha(
      await fs.readFile('apps/api/src/modules/answer/answer-prompt.service.ts'),
    ),
    scope:
      'Fixed authorized synthetic contexts, direct-vs-real-LiteLLM paired Flash generation; shared budget enforced at the actual upstream send. No parsing, retrieval, embedding or BGE calls. Semantic review required.',
  };
  if (previous) {
    for (const key of [
      'inputSha256',
      'corpusSha256',
      'gatewayConfigSha256',
      'promptSourceSha256',
    ])
      if (previous.report.plan[key] !== plan[key])
        throw Error('Continuation input or configuration changed');
    plan.previous = {
      path: previous.path,
      sha256: previous.sha256,
      budget: previous.report.budget,
    };
  }
  return { plan, cases, prompts, startRound };
}
module.exports = { prepareComparison, CASE_IDS, assertPreviousRound };
