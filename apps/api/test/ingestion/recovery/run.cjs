const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdir, rename, writeFile, readFile } = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const {
  LifecycleEnvironment,
  eventually,
} = require('../../access-lifecycle/environment.cjs');
const { active } = require('../release/workflow.cjs');
const {
  rollbackBlockers,
  rollbackSnapshot,
} = require('../release/rollback-gate.cjs');
const { root, gitState, fingerprint } = require('../complex-quality/trace.cjs');
const { backup, verify, restore } = require('./archive.cjs');
const { context, seed, snapshot, validate, replay } = require('./scenario.cjs');

class RecoveryTarget extends LifecycleEnvironment {
  async launchApplication() {}
  async launchForVerification() {
    await super.launchApplication();
  }
}

function modelSpace(env) {
  const settings = env.applicationOptions.env;
  return Object.fromEntries(
    [
      'EMBEDDING_PROVIDER',
      'OLLAMA_EMBEDDING_MODEL',
      'EMBEDDING_MODEL_REVISION',
      'RAG_EMBEDDING_DIMENSIONS',
      'OLLAMA_KG_MODEL',
      'OLLAMA_KG_MODEL_REVISION',
      'RAG_CHUNK_SIZE',
      'RAG_CHUNK_OVERLAP',
    ].map((key) => [key, settings[key]]),
  );
}

async function imageVersions(env) {
  const ids = (await env.compose('ps', '-q')).split('\n');
  const containers = JSON.parse(
    execFileSync('docker', ['inspect', ...ids], { encoding: 'utf8' }),
  );
  return Object.fromEntries(
    containers.map((c) => [
      c.Config.Labels['com.docker.compose.service'],
      { tag: c.Config.Image, id: c.Image },
    ]),
  );
}

async function drain(env) {
  await eventually(
    async () => {
      const state = await rollbackSnapshot(env);
      return rollbackBlockers({ ...state, queueConsumers: 0 }).length === 0;
    },
    'jobs and queues drained',
    45000,
  );
}

async function offline(env) {
  await assert.rejects(
    fetch(env.baseUrl + '/api/v1/health', {
      signal: AbortSignal.timeout(1000),
    }),
  );
  assert.equal(env.api, undefined);
}

async function rejectionCases(env, directory, manifest) {
  const model = modelSpace(env);
  await assert.rejects(
    verify(directory, {
      ...model,
      EMBEDDING_MODEL_REVISION: 'fixture-mismatch',
    }),
    /Model space mismatch/,
  );
  await offline(env);
  const file = path.join(directory, manifest.objects[0].sha256 + '.object');
  const missing = file + '.missing';
  await rename(file, missing);
  try {
    await assert.rejects(verify(directory, model), { code: 'ENOENT' });
    await offline(env);
  } finally {
    await rename(missing, file);
  }
  const dump = path.join(directory, manifest.archives[0].file);
  const original = await readFile(dump);
  try {
    await writeFile(dump, Buffer.from('corrupted archive'));
    await assert.rejects(verify(directory, model), /Backup checksum mismatch/);
    await offline(env);
  } finally {
    await writeFile(dump, original);
  }
  return [
    'model-space-mismatch',
    'missing-object',
    'corrupt-postgresql-archive',
  ];
}

async function cleanup(env) {
  await env.close();
  const label = 'label=com.docker.compose.project=' + env.project;
  for (const args of [
    ['ps', '-aq'],
    ['volume', 'ls', '-q'],
    ['network', 'ls', '-q'],
  ]) {
    assert.equal(
      execFileSync('docker', [...args, '--filter', label], {
        encoding: 'utf8',
      }).trim(),
      '',
    );
  }
}

async function run() {
  const output = path.join(
    root,
    'reports/ingestion-recovery',
    new Date().toISOString().replaceAll(':', '-'),
  );
  await mkdir(output, { recursive: true });
  const sourceDir = path.join(output, 'source');
  const targetDir = path.join(output, 'target');
  const directory = path.join(output, 'backup');
  for (const folder of [sourceDir, targetDir, directory]) await mkdir(folder);
  const report = {
    git: gitState(),
    tools: await fingerprint(__dirname),
    compiled: await fingerprint(path.join(root, 'apps/api/dist/src')),
    paidModelCalls: 0,
    status: 'running',
  };
  const save = () =>
    writeFile(
      path.join(output, 'report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
  const progress = async (stage) => {
    report.stage = stage;
    console.log(stage);
    await save();
  };
  const source = new LifecycleEnvironment();
  try {
    let manifest, data, before;
    try {
      await progress('Start source and seed fixtures');
      await source.start(sourceDir);
      data = await seed(await context(source));
      await progress('Stop ingress and consumers at the checkpoint');
      await drain(source);
      assert.equal((await source.command('stats')).outboundFetches, 0);
      await source.stopApplication();
      report.checkpoint = await rollbackSnapshot(source);
      assert.deepEqual(rollbackBlockers(report.checkpoint), []);
      const checkpointAt = new Date().toISOString();
      const start = performance.now();
      before = await snapshot(source);
      manifest = await backup(source, directory, {
        checkpointAt,
        git: report.git,
        versions: await imageVersions(source),
        modelSpace: modelSpace(source),
        indexes: {
          elasticsearch: 'rebuild',
          neo4j: 'rebuild',
          queues: 'start empty',
        },
        businessDigests: before,
        priorHeads: data.heads,
      });
      report.backupMs = Math.round(performance.now() - start);
    } finally {
      await cleanup(source);
      report.sourceRemoved = true;
    }

    const target = new RecoveryTarget();
    try {
      const start = performance.now();
      await progress('Start independent target with HTTP offline');
      await target.start(targetDir);
      assert.notEqual(target.project, source.project);
      assert.deepEqual(await imageVersions(target), manifest.versions);
      for (const index of ['acceptance_documents', 'acceptance_chunks'])
        assert.equal(await target.elastic.indices.exists({ index }), false);
      const graph = target.graph.session();
      try {
        assert.equal(
          (await graph.run('MATCH (n) RETURN count(n) AS count')).records[0]
            .get('count')
            .toNumber(),
          0,
        );
      } finally {
        await graph.close();
      }
      await offline(target);
      const verified = await verify(directory, modelSpace(target));
      await progress('Restore PostgreSQL, MongoDB and objects');
      await restore(target, directory, verified);
      assert.deepEqual(await snapshot(target), before);
      report.rpoSeconds = 0;

      await progress(
        'Rebuild indexes and verify authorization within the target',
      );
      target.password = source.password;
      await target.launchForVerification();
      const ctx = await context(target);
      const { published } = data;
      await ctx.actors.admin(
        'POST',
        '/documents/' + published.id + '/rebuild-indexes',
        {},
        202,
      );
      let heads;
      await eventually(
        async () => {
          heads = await active(target, published.id, published.version);
          return heads.every(
            (head) =>
              data.heads.find((old) => old.pipeline === head.pipeline)
                .generation !== head.generation,
          );
        },
        'new search, RAG and KG generations',
        45000,
      );
      report.generations = { before: data.heads, after: heads };
      await validate(ctx, data);
      report.rtoMs = Math.round(performance.now() - start);
      assert.ok(report.rtoMs <= 1800000);
      assert.equal((await target.command('stats')).outboundFetches, 0);
      report.completedBatchId = data.batch.planId;

      await progress('Replay old and duplicate deliveries');
      report.replay = await replay(ctx, data, heads);
      await drain(target);
      await validate(ctx, data);
      assert.equal((await target.command('stats')).outboundFetches, 0);
    } finally {
      await cleanup(target);
      report.targetRemoved = true;
    }

    const rejected = new RecoveryTarget();
    try {
      await progress('Check rejection cases with target HTTP offline');
      await rejected.start(targetDir + '/..');
      report.rejections = await rejectionCases(rejected, directory, manifest);
    } finally {
      await cleanup(rejected);
      report.rejectionTargetRemoved = true;
    }
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack;
    throw error;
  } finally {
    await save();
    console.log(output);
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
