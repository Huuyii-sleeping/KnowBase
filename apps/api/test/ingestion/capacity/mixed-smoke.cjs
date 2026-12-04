const assert = require('node:assert/strict');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { setTimeout: pause } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const os = require('node:os');
const { Workbook } = require('exceljs');
const {
  AcceptanceEnvironment,
  root,
} = require('../acceptance/environment.cjs');
const { httpClient } = require('../acceptance/http.cjs');
const { sha } = require('../release/workflow.cjs');
const { gitState } = require('../complex-quality/trace.cjs');
const {
  rollbackBlockers,
  rollbackSnapshot,
} = require('../release/rollback-gate.cjs');
const { distribution, stageMetrics } = require('./metrics.cjs');
const { sustainedSearch, verifyLongSource } = require('./sustained-search.cjs');

const ollama = 'http://127.0.0.1:11434';
const embedding = 'nomic-embed-text:latest';
const graph = 'qwen2.5:0.5b';
const sampleFact = 'Orchid Logistics';
const finalFact = 'Zebrafish Quay';
const stages = ['search', 'rag', 'kg'];
const deadlineMs = 5 * 60 * 1000;

async function poll(check, label, limit = deadlineMs) {
  const end = performance.now() + limit;
  do {
    const result = await check();
    if (result) return result;
    await pause(250);
  } while (performance.now() < end);
  throw Error('Mixed workload timed out: ' + label);
}

async function login(env, events, role) {
  const auth = await httpClient(env.baseUrl, null, events)(
    'POST',
    '/auth/login',
    { username: 'acceptance-' + role, password: env.password },
    201,
  );
  return httpClient(env.baseUrl, auth.accessToken, events);
}

async function workbook() {
  const book = new Workbook();
  const sheet = book.addWorksheet('Manifest');
  sheet.addRow(['ID', 'Destination', 'Pallets']);
  for (let i = 1; i <= 1000; i++) {
    sheet.addRow([i, i === 1000 ? finalFact : 'East Port', i % 25]);
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function graphSourceStatus(env, documentId, generationId, sampleFact) {
  const session = env.graph.session();
  try {
    const {
      records: [record],
    } = await session.run(
      `MATCH (c:DocumentChunk {documentId: $documentId, generationId: $generationId})
       OPTIONAL MATCH (c)-[:MENTIONS]->(e:KnowledgeEntity)
       WHERE toLower(e.name) = toLower($sampleFact) AND c.content CONTAINS $sampleFact
       RETURN count(DISTINCT c) AS chunks, count(DISTINCT e) AS matchingEntities`,
      { documentId, generationId, sampleFact },
    );
    return {
      chunks: record.get('chunks').toNumber(),
      sampleEntityLinked: record.get('matchingEntities').toNumber() > 0,
    };
  } finally {
    await session.close();
  }
}

async function ingest(env, actors, input, evidence) {
  const started = performance.now();
  evidence.inputBytes = input.bytes.length;
  evidence.inputSha256 = sha(input.bytes);
  const form = new FormData();
  form.set('file', new Blob([input.bytes], { type: input.type }), input.name);
  form.set('title', input.title);
  form.set('team', 'quality');
  form.set('visibility', 'TEAM');
  const created = await actors.owner('POST', '/documents', form, 201);
  evidence.documentId = created.id;
  evidence.uploadMs = performance.now() - started;
  const route = '/documents/' + created.id;
  let doc = await poll(async () => {
    const current = await actors.owner('GET', route);
    assert.notEqual(current.parseStatus, 'FAILED', current.parseError);
    return (current.parseStatus === 'READY' && current.content) ||
      current.ingestion.task.state === 'needs_review'
      ? current
      : null;
  }, 'parse ' + input.name);
  evidence.parseReadyMs = performance.now() - started;
  if (doc.ingestion.task.state === 'needs_review') {
    evidence.reviewRequired = true;
    const taskId = doc.ingestion.task.id;
    const draft = await actors.owner('GET', route + '/parse-drafts/' + taskId);
    for (const fact of input.facts)
      assert.ok(draft.markdown.includes(fact), fact);
    await actors.owner(
      'POST',
      route + '/parse-review',
      {
        taskId,
        accept: true,
        acknowledgeIssues: true,
        note: 'Synthetic smoke readback',
      },
      201,
    );
    doc = await actors.owner('GET', route);
  }
  for (const fact of input.facts)
    assert.ok(doc.content.markdown.includes(fact), fact);
  if (input.rows) {
    const table = doc.content.markdown
      .split('\n')
      .filter((line) => line.startsWith('|'));
    evidence.tableDataRows = table.length - 2;
    assert.equal(evidence.tableDataRows, input.rows);
  }
  const source = await actors.owner(
    'GET',
    '/storage/object?key=' + encodeURIComponent(doc.storageKey),
  );
  assert.equal(sha(source), evidence.inputSha256);
  const publishedAt = performance.now();
  await actors.owner('POST', route + '/submit-review', {}, 201);
  await actors.admin('POST', route + '/review', { approved: true }, 201);
  evidence.publishMs = performance.now() - publishedAt;
  const readHeads = async () => {
    const rows = await env.source.query(
      'SELECT pipeline, version, generation FROM kh_index_head WHERE document_id=$1 AND NOT deleted',
      [doc.id],
    );
    return rows.filter(
      (head) => head.version === doc.version && head.generation,
    );
  };
  const rag = await poll(
    async () => (await readHeads()).find((head) => head.pipeline === 'rag'),
    'RAG index ' + input.name,
  );
  evidence.ragReadyMs = performance.now() - publishedAt;
  const chunks = await env.elastic.search({
    index: 'acceptance_chunks',
    size: 1000,
    query: {
      term: {
        generation_id: rag.generation,
      },
    },
  });
  assert.ok(chunks.hits.hits.length > 0);
  assert.ok(
    chunks.hits.hits.every((hit) => hit._source.ingestion.ranges.length > 0),
  );
  for (const fact of input.facts)
    assert.ok(
      chunks.hits.hits.some((hit) => hit._source.content.includes(fact)),
      fact,
    );
  evidence.chunks = chunks.hits.hits.length;
  evidence.bodySha256 = sha(doc.content.markdown);
  await actors.outsider('GET', route, undefined, 403);
  await poll(async () => {
    evidence.heads = await readHeads();
    if (
      stages.every((stage) =>
        evidence.heads.some((head) => head.pipeline === stage),
      )
    )
      return true;
    const dead = await env.source.query(
      `SELECT DISTINCT r.consumer,r.last_error,r.attempt FROM kh_pipeline_receipt r
       JOIN kh_pipeline_outbox o ON o.event_id=r.event_id
       WHERE r.status='DEAD' AND o.body::jsonb->>'documentId'=$1`,
      [doc.id],
    );
    if (dead.length) {
      evidence.deadReceipts = dead;
      evidence.delivery = await rollbackSnapshot(env);
      throw Error(dead[0].consumer + ': ' + dead[0].last_error);
    }
    return false;
  }, 'all indexes ' + input.name);
  if (input.graphFact) {
    const { generation } = evidence.heads.find(
      (head) => head.pipeline === 'kg',
    );
    evidence.graph = await graphSourceStatus(
      env,
      doc.id,
      generation,
      input.graphFact,
    );
    assert.equal(evidence.graph.chunks, evidence.chunks);
    assert.equal(
      evidence.graph.sampleEntityLinked,
      true,
      'Table destination is missing from its graph source',
    );
  }
  evidence.indexMs = performance.now() - publishedAt;
  evidence.endToEndMs = performance.now() - started;
  return doc;
}

async function mixed(env, actors, baseline, input, evidence) {
  const times = [];
  let finished = false;
  const queries = (async () => {
    while (!finished && times.length < 60) {
      const start = performance.now();
      evidence.queryAttempts = times.length + 1;
      const result = await actors.reader(
        'POST',
        '/search/hybrid',
        { query: sampleFact, topK: 5 },
        201,
      );
      assert.ok(
        result.items.some((hit) => hit.documentId === baseline.id),
        'Baseline missing during ingestion',
      );
      times.push(performance.now() - start);
      await pause(1000);
    }
  })();
  const writing = ingest(env, actors, input, evidence).finally(() => {
    finished = true;
  });
  const results = await Promise.allSettled([queries, writing]);
  evidence.queryLatencyMs = distribution(times);
  for (const result of results)
    if (result.status === 'rejected') throw result.reason;
  assert.ok(times.length >= 2);
  return results[1].value;
}

async function run() {
  const output = path.join(
    root,
    'reports/ingestion-capacity',
    'mixed-' + new Date().toISOString().replaceAll(':', '-'),
  );
  await mkdir(output, { recursive: true });
  const events = [];
  const report = {
    status: 'running',
    paidModelCalls: 0,
    git: gitState(),
    toolSha256: sha(await readFile(__filename)),
    events,
    host: {
      arch: process.arch,
      cpus: os.cpus().length,
      memoryBytes: os.totalmem(),
    },
    baseline: {},
    workloads: [],
  };
  const save = () =>
    writeFile(
      path.join(output, 'report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
  const scanPath = process.env.MIXED_SCAN_PATH;
  const mineru = process.env.MIXED_MINERU_URL;
  const env = new AcceptanceEnvironment();
  env.composeFiles.push('docker-compose.ingestion-capacity-test.yml');
  try {
    const response = await fetch(ollama + '/api/tags', {
      signal: AbortSignal.timeout(5000),
    });
    assert.ok(response.ok);
    const { models } = await response.json();
    report.models = Object.fromEntries(
      [embedding, graph].map((name) => {
        const digest = models.find((entry) => entry.name === name)?.digest;
        assert.match(digest ?? '', /^[a-f0-9]{64}$/);
        return [name, digest];
      }),
    );
    if (scanPath) {
      assert.equal(new URL(mineru).hostname, '127.0.0.1');
      const spec = await fetch(new URL('/openapi.json', mineru), {
        signal: AbortSignal.timeout(5000),
      });
      assert.ok(spec.ok && (await spec.json()).paths['/v1/tasks']);
    }
    env.applicationEnvironment = {
      DOCUMENT_PARSER: scanPath ? 'mineru' : 'native',
      MINERU_BASE_URL: scanPath ? mineru : 'http://127.0.0.1:1',
      OLLAMA_BASE_URL: ollama,
      OLLAMA_EMBEDDING_MODEL: embedding,
      EMBEDDING_MODEL_REVISION: 'sha256:' + report.models[embedding],
      OLLAMA_KG_MODEL: graph,
      OLLAMA_KG_MODEL_REVISION: 'sha256:' + report.models[graph],
      RAG_RERANKER: 'rule',
      DEEPSEEK_API_KEY: '',
      OPENAI_API_KEY: '',
    };
    await env.start(output);
    const actors = {};
    for (const role of ['owner', 'admin', 'reader', 'outsider'])
      actors[role] = await login(env, events, role);
    console.log('Publish baseline with real local models');
    const baseline = await ingest(
      env,
      actors,
      {
        name: 'baseline.txt',
        title: 'Orchid Logistics transfer policy',
        type: 'text/plain',
        bytes: Buffer.from(
          'Orchid Logistics ships parcels to Fern Harbor. Orchid Logistics assigns 731 units to Fern Harbor.',
        ),
        facts: [sampleFact, '731 units'],
      },
      report.baseline,
    );
    const inputs = [
      {
        name: 'large.xlsx',
        title: 'Warehouse manifest',
        rows: 1000,
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        bytes: await workbook(),
        facts: ['East Port', finalFact],
        graphFact: finalFact,
      },
    ];
    if (scanPath)
      inputs.push({
        name: 'scanned-en.pdf',
        title: 'Scanned service agreement',
        type: 'application/pdf',
        bytes: await readFile(scanPath),
        facts: ['within 30 days', '5%', '100 dollars', '12 months'],
      });
    const failures = [];
    let workbookDocument;
    for (const input of inputs) {
      const evidence = { name: input.name, status: 'running' };
      report.workloads.push(evidence);
      console.log('Run searches while ingesting ' + input.name);
      try {
        const document = await mixed(env, actors, baseline, input, evidence);
        if (input.rows) workbookDocument = document;
        if (failures.length === 0) {
          const drainStart = performance.now();
          await poll(
            async () =>
              rollbackBlockers({
                ...(await rollbackSnapshot(env)),
                queueConsumers: 0,
              }).length === 0,
            'delivery drain',
            30000,
          );
          evidence.drainMs = performance.now() - drainStart;
        }
        evidence.status = 'passed';
      } catch (error) {
        evidence.error = error.message;
        evidence.status = 'failed';
        failures.push(error);
      } finally {
        await save();
      }
    }
    if (failures.length) throw failures[0];
    report.longSource = await verifyLongSource(
      actors,
      workbookDocument,
      finalFact,
      env.applicationEnvironment.DOCUMENT_PARSER,
    );
    if (process.env.MIXED_SUSTAINED === '1') {
      console.log('Run 120 long-source searches over four minutes');
      report.sustained = {};
      await save();
      await sustainedSearch(
        actors,
        workbookDocument,
        finalFact,
        report.longSource,
        report.sustained,
      );
    }
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    if (report.workloads.at(-1)?.status === 'running')
      report.workloads.at(-1).status = 'failed';
    report.error = error.message;
    throw error;
  } finally {
    try {
      const log = await readFile(path.join(output, 'api.log'), 'utf8').catch(
        (error) => {
          if (error.code !== 'ENOENT') throw error;
          return '';
        },
      );
      for (const entry of [report.baseline, ...report.workloads])
        entry.stageMetrics = stageMetrics(log, new Set([entry.documentId]));
    } finally {
      try {
        await env.close();
        report.cleanup = (await env.compose('ps', '-aq')).length === 0;
      } finally {
        await save();
        console.log(output);
      }
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
