const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { readFile } = require('node:fs/promises');
const { appendFileSync } = require('node:fs');
const { parseEnv, promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { dataset, root } = require('../assessment/dataset.cjs');
const {
  newArchive,
  collectionJournal,
  archiveAssessment,
} = require('../assessment/archive.cjs');
const { collectQuestions } = require('../assessment/collect.cjs');
const {
  bgeIdentity,
  mineruIdentity,
} = require('../runtime-check/identity.cjs');
const { preflight } = require('../runtime-check/preflight.cjs');
const { fingerprint, gitState } = require('../complex-quality/trace.cjs');
const { AcceptanceEnvironment } = require('../acceptance/environment.cjs');
const { digest } = require('../protocol/validate.cjs');
const { ModelServices } = require('./services.cjs');
const { login } = require('./client.cjs');
const {
  createDocument,
  publish,
  sourceReadback,
} = require('./corpus.cjs');
const { lifecycle } = require('./lifecycle.cjs');
const { requireFlash } = require('../answer-output/evaluation-model.cjs');

async function telemetry(file) {
  try {
    return (await readFile(file, 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
async function run(output) {
  const data = await dataset();
  // Historical Pro protocols remain readable but may no longer launch paid runs.
  requireFlash(data.protocol.identities.answer.requestedModel);
  requireFlash(data.protocol.configuration.DEEPSEEK_MODEL);
  const save = await newArchive(output);
  const phase = process.env.QUALITY_LIVE_PHASE || 'full';
  assert.ok(['full', 'lifecycle-only'].includes(phase));
  const report = {
    phase,
    schema: 'ingestion-live-quality-v1',
    startedAt: new Date().toISOString(),
    git: gitState(),
    dataset: data.identity,
    tools: await fingerprint(__dirname),
    source: await fingerprint(path.join(root, 'apps/api/src')),
    compiled: await fingerprint(path.join(root, 'apps/api/dist/src')),
    lockfileSha256: digest(
      await readFile(path.join(root, 'pnpm-lock.yaml')),
    ),
    host: {
      platform: os.platform(),
      arch: os.arch(),
      cpu: os.cpus()[0].model,
      logicalCpus: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      freeMemoryBytes: os.freemem(),
      otherWorkloads: 'not-isolated-from-host',
      modelDevice: 'BGE MPS; Ollama device not measured',
    },
    status: 'running',
    stage: 'runtime',
    bindings: [],
    sources: [],
    lifecycle: [],
    limitations: [
      'synthetic authored-and-inspected corpus; not blind or production accuracy',
      'single baseline only; paired non-regression not executed',
      'supplier alias is not immutable revision',
    ],
  };
  const models = new ModelServices(),
    env = new AcceptanceEnvironment();
  const traceFile = path.join(output, 'telemetry.jsonl');
  try {
    assert.ok(
      process.env.QUALITY_RUNTIME_ENV_FILE,
      'Explicit local configuration file required',
    );
    const credentials = parseEnv(
      await readFile(process.env.QUALITY_RUNTIME_ENV_FILE, 'utf8'),
    );
    let runtime = {
      DEEPSEEK_API_KEY: credentials.DEEPSEEK_API_KEY,
      DEEPSEEK_BASE_URL: credentials.DEEPSEEK_BASE_URL,
      ...process.env,
      DEEPSEEK_MODEL: data.protocol.identities.answer.requestedModel,
      CHAT_MODEL_PROVIDER: 'deepseek',
      RAG_RERANKER: 'bge',
    };
    runtime = await models.start(root, output, runtime);
    const mineruSnapshot = JSON.parse(
      await readFile(runtime.QUALITY_MINERU_SNAPSHOT),
    );
    const bgeSnapshot = JSON.parse(
      await readFile(runtime.QUALITY_BGE_SNAPSHOT),
    );
    const manifestBytes = await readFile(
      path.join(root, data.protocol.identities.bge.manifest),
    );
    report.preflight = await preflight(data.protocol, runtime, {
      mineru: mineruIdentity(
        mineruSnapshot,
        data.protocol.identities.mineru,
      ),
      bge: bgeIdentity(
        bgeSnapshot,
        JSON.parse(manifestBytes),
        manifestBytes,
      ),
    });
    assert.equal(
      report.preflight.status,
      'services-preflight-passed',
      'Runtime preflight blocked',
    );
    env.applicationEntrypoint = path.join(__dirname, 'api.cjs');
    env.applicationEnvironment = {
      ...Object.fromEntries(
        Object.entries(data.protocol.configuration).map(([k, v]) => [
          k,
          String(v),
        ]),
      ),
      MINERU_BASE_URL: runtime.MINERU_BASE_URL,
      BGE_RERANK_URL: runtime.BGE_RERANK_URL,
      DEEPSEEK_API_KEY: runtime.DEEPSEEK_API_KEY,
      DEEPSEEK_BASE_URL: runtime.DEEPSEEK_BASE_URL,
      EMBEDDING_MODEL_REVISION:
        'sha256:' + data.protocol.identities.embedding.expectedDigest,
      OLLAMA_KG_MODEL_REVISION:
        'sha256:' + data.protocol.identities.kg.expectedDigest,
      QUALITY_TELEMETRY_FILE: traceFile,
    };
    report.stage = 'isolated-services';
    await env.start(output);
    const effective = JSON.parse(
      await readFile(path.join(output, 'effective-config.json')),
    );
    assert.deepEqual(
      effective,
      Object.fromEntries(
        Object.entries(data.protocol.configuration).map(([k, v]) => [
          k,
          String(v),
        ]),
      ),
      'Effective API configuration differs from frozen protocol',
    );
    report.effectiveConfigSha256 = digest(JSON.stringify(effective));
    const containers = (await env.compose('ps', '-q'))
      .split('\n')
      .filter(Boolean);
    const { stdout } = await promisify(execFile)('docker', [
      'inspect',
      ...containers,
    ]);
    report.containers = JSON.parse(stdout).map((c) => ({
      image: c.Image,
      memoryLimitBytes: c.HostConfig.Memory,
      nanoCpus: c.HostConfig.NanoCpus,
      project: c.Config.Labels['com.docker.compose.project'],
    }));
    const actors = await login(env.baseUrl, env);
    report.stage = 'import-and-publish';
    await save('ingestion-exposure.json', {
      at: new Date().toISOString(),
      dataset: data.identity,
      status:
        'document bytes about to enter actual parsing/embedding/KG; no gold sent',
    });
    for (const doc of data.documents) {
      const document = await createDocument(actors, doc);
      await actors.reader(
        'GET',
        '/documents/' + document.id,
        undefined,
        403,
      );
      if (doc.status === 'PUBLISHED') await publish(env, actors, document);
      if (doc.status === 'PUBLISHED' && doc.visibility === 'TEAM')
        await actors.reader(
          'GET',
          '/documents/' + document.id,
          undefined,
          200,
        );
      else
        await actors.reader(
          'GET',
          '/documents/' + document.id,
          undefined,
          403,
        );
      await actors.outsider(
        'GET',
        '/documents/' + document.id,
        undefined,
        403,
      );
      report.bindings.push({ id: doc.id, documentId: document.id });
      report.sources.push(
        await sourceReadback(env, actors, doc, document),
      );
      console.log(
        JSON.stringify({
          stage: 'import',
          document: doc.id,
          status: doc.status,
        }),
      );
    }
    for (const question of data.questions)
      for (const e of question.evidence) {
        const source = report.sources.find((s) => s.id === e.document);
        assert.ok(
          source.markdown.includes(e.quote),
          'Persisted evidence missing',
        );
        assert.ok(
          source.chunks.some((c) => c.content.includes(e.quote)),
          'Indexed evidence missing',
        );
      }
    report.artifacts = {
      sources: await save('sources.json', report.sources),
      bindings: await save('bindings.json', report.bindings),
    };
    if (phase === 'full') {
      report.stage = 'questions';
      await save('exposure.json', {
        at: new Date().toISOString(),
        dataset: data.identity,
        status:
          'first-real-retrieval-and-answer-requests-starting; corpus now exposed',
        order: 'repeat 1,2,3; frozen question order',
      });
      const journal = await collectionJournal(
        path.join(output, 'journal'),
      );
      const observations = await collectQuestions(data, report.bindings, {
        request: actors.reader,
        fallbackCount: async () =>
          (await telemetry(traceFile)).filter(
            (e) => e.type === 'rerank' && e.fallback,
          ).length,
        appendStage: journal.appendStage,
        append: async (record) => {
          await journal.append(record);
          console.log(
            JSON.stringify({
              stage: 'question',
              id: record.id,
              repeat: record.repeat,
              status: record.answer.status,
              answerStatus: record.answer.body?.status,
              bgeFallback: record.bgeFallbackRequests,
            }),
          );
        },
      });
      report.artifacts.observations = await save(
        'observations.json',
        observations,
      );
      report.questionScore = await archiveAssessment(
        data,
        observations,
        path.join(output, 'unreviewed'),
      );
    }
    report.stage = 'lifecycle';
    report.lifecycle = await lifecycle(
      env,
      actors,
      report.bindings,
      (event) =>
        appendFileSync(
          path.join(output, 'lifecycle-events.jsonl'),
          JSON.stringify(event) + '\n',
        ),
    );
    report.artifacts.lifecycle = await save(
      'lifecycle.json',
      report.lifecycle,
    );
    report.stage = 'source-stability';
    for (const s of report.sources) {
      const doc = await actors.owner(
        'GET',
        '/documents/' + s.documentId,
        undefined,
        200,
      );
      assert.equal(doc.version, s.version);
      assert.equal(doc.contentId, s.contentId);
      assert.equal(digest(doc.content.markdown), s.bodySha256);
    }
    const trace = await telemetry(traceFile);
    report.modelCalls = trace
      .filter((e) => e.type === 'answer-model')
      .map((e) => ({
        httpStatus: e.httpStatus,
        actualModel: e.response?.model || null,
        fingerprint: e.response?.system_fingerprint || null,
        usage: e.response?.usage || null,
        error: e.error || null,
      }));
    report.bgeFallbackRequests = trace.filter(
      (e) => e.type === 'rerank' && e.fallback,
    ).length;
    assert.ok(
      report.modelCalls.length,
      'No actual model transport was observed',
    );
    report.status =
      phase === 'full'
        ? 'collected-requires-semantic-review'
        : 'lifecycle-only-passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
    console.log(
      JSON.stringify({
        stage: report.stage,
        status: 'failed',
        error: error.message,
      }),
    );
  } finally {
    try {
      await env.close();
      report.isolatedServicesRemoved = true;
    } catch {
      report.isolatedServicesRemoved = false;
      report.status = 'failed';
    }
    try {
      await models.close();
      report.ownedModelServicesRemoved = true;
    } catch {
      report.ownedModelServicesRemoved = false;
      report.status = 'failed';
    }
    report.finishedAt = new Date().toISOString();
    report.toolsStable =
      report.tools.sha256 === (await fingerprint(__dirname)).sha256;
    if (!report.toolsStable) report.status = 'failed';
    await save('report.json', report);
  }
  return report;
}
if (require.main === module)
  run(path.resolve(process.argv[2] || 'reports/ingestion-live/new-run'))
    .then((r) => {
      console.log(JSON.stringify({ status: r.status, stage: r.stage }));
      if (
        ![
          'collected-requires-semantic-review',
          'lifecycle-only-passed',
        ].includes(r.status)
      )
        process.exitCode = 1;
    })
    .catch(() => {
      console.error('Live run failed before report creation');
      process.exitCode = 1;
    });
module.exports = { run, telemetry };
