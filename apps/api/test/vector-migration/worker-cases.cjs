const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const {
  createRuntime,
  MESSAGE_QUEUE_NAMES,
} = require('../delivery/runtime.cjs');
const { eventually } = require('../delivery/environment.cjs');
const { document, chunks } = require('./fixtures.cjs');
async function workerCases(r, endpoints, admin) {
  const build = (file, name, ...args) => new (load(file)[name])(...args);
  const deliveries = createRuntime(r.source, endpoints.brokerUrl, {
    retryMs: 100,
  });
  const plans = build(
    'pipeline/upgrades/upgrade-plan.store.js',
    'UpgradePlanStore',
    r.source,
  );
  const policy = {
    snapshot: () => ({
      target: { protocol: 'index-upgrade-v1' },
      hash: 'fixed-m2-worker',
    }),
    matches: (hash) => hash === 'fixed-m2-worker',
  };
  const doc = await document(r),
    rows = chunks(doc, r.embedding.fingerprint),
    old = randomUUID();
  await r.es.stageChunks(doc.id, old, rows);
  // Represents the pre-migration published ES generation.
  await r.source.query(
    "INSERT INTO kh_index_head(document_id,pipeline,version,generation)VALUES($1,'rag',1,$2)",
    [doc.id, old],
  );
  const next = await r.switches.prepare(admin);
  const scan = build(
    'pipeline/upgrades/upgrade-scan.store.js',
    'UpgradeScanStore',
    r.source,
  );
  const previews = build(
    'pipeline/upgrades/upgrade-preview.service.js',
    'UpgradePreviewService',
    scan,
    { findByContentId: async () => null },
    plans,
    policy,
    r.migration,
  );
  const commands = build(
    'pipeline/upgrades/upgrade-command.service.js',
    'UpgradeCommandService',
    r.source,
    policy,
  );
  const dispatches = build(
    'pipeline/upgrades/upgrade-dispatch.store.js',
    'UpgradeDispatchStore',
    r.source,
    deliveries.outbox,
  );
  const execution = build(
    'pipeline/upgrades/upgrade-execution.store.js',
    'UpgradeExecutionStore',
    r.source,
  );
  const runner = build(
    'pipeline/upgrades/upgrade-runner.service.js',
    'UpgradeRunnerService',
    execution,
    policy,
    r.heads,
    {
      findByContentId: async () => {
        throw Error('no body read in vector migration');
      },
    },
    null,
    null,
    null,
    r.migration,
  );
  const consumer = build(
    'pipeline/rag/rag-pipeline.consumer.js',
    'RagPipelineConsumer',
    deliveries.messages,
    {},
    runner,
  );
  let count = 0;
  const backfill = r.migration.backfill.bind(r.migration);
  r.migration.backfill = async (...args) => {
    if (count++ === 0) throw Error('injected transient');
    return backfill(...args);
  };
  try {
    await consumer.consume();
    const plan = await previews.create(admin, {
      documentIds: [doc.id],
      vectorCollection: next.name,
      intervalMs: 100,
    });
    assert.equal(plan.tasks.length, 1);
    assert.equal(plan.tasks[0].pipeline, 'rag');
    await commands.apply(plan.plan.id, 'start');
    assert.ok(await dispatches.dispatch(2, policy.matches));
    await deliveries.relay.tick();
    await eventually(
      async () => {
        await deliveries.relay.tick();
        const report = await plans.summary(plan.plan.id);
        return report.tasks.some((t) => t.state === 'succeeded');
      },
      'RabbitMQ migration retried and completed',
      30000,
    );
    const state = await plans.summary(plan.plan.id);
    assert.equal(state.activeDocuments, 1);
    const [{ generation }] = await r.source.query(
      "SELECT generation FROM kh_index_head WHERE document_id=$1 AND pipeline='rag'",
      [doc.id],
    );
    assert.equal(generation, old, 'migration must not rewrite official head');
    const [task] = await r.source.query(
      'SELECT * FROM kh_index_upgrade_task WHERE item_id=(SELECT id FROM kh_index_upgrade_item WHERE plan_id=$1)',
      [plan.plan.id],
    );
    const before = count;
    await runner.run({ taskId: task.id, dispatchId: task.dispatch_id }, 'rag');
    assert.equal(count, before, 'completed duplicate delivery has no effect');
    // Late manual round is rejected by dispatch fencing.
    await runner.run({ taskId: task.id, dispatchId: randomUUID() }, 'rag');
    assert.equal(count, before);
    assert.ok(count >= 2);
    return {
      plan: plan.plan.id,
      target: next.name,
      attempts: count,
      duplicateNoop: true,
    };
  } finally {
    r.migration.backfill = backfill;
    await deliveries.close();
  }
}
module.exports = { workerCases };
