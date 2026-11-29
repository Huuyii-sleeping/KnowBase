const assert = require('node:assert/strict');
const { httpClient } = require('../acceptance/http.cjs');
async function actorsFor(env) {
  const actors = {};
  for (const role of ['owner', 'admin', 'reader', 'outsider']) {
    const auth = await httpClient(env.baseUrl, null, env.events)(
      'POST',
      '/auth/login',
      { username: 'acceptance-' + role, password: env.password },
      201,
    );
    actors[role] = httpClient(env.baseUrl, auth.accessToken, env.events);
  }
  return actors;
}
async function footprint(env) {
  const [postgres] = await env.source.query(`SELECT
    (SELECT count(*)::int FROM kh_document) documents,
    (SELECT count(*)::int FROM kh_document_parse_task) parse_tasks,
    (SELECT count(*)::int FROM kh_pipeline_outbox) outbox,
    (SELECT count(*)::int FROM kh_pipeline_receipt) receipts,
    (SELECT count(*)::int FROM kh_index_head) heads`);
  const mongo = {};
  for (const name of [
    'document_content',
    'document_assets',
    'document_evidence',
    'ingestion_chunks',
    'ingestion_embeddings',
  ])
    mongo[name] = await env.db.collection(name).countDocuments({});
  const bucket = await env.objects.bucketExists('acceptance');
  const keys = [];
  if (bucket)
    for await (const object of env.objects.listObjectsV2(
      'acceptance',
      '',
      true,
    ))
      keys.push(object.name);
  const elastic = {};
  for (const index of ['acceptance_documents', 'acceptance_chunks'])
    elastic[index] = (await env.elastic.indices.exists({ index }))
      ? (await env.elastic.count({ index })).count
      : null;
  const session = env.graph.session();
  let graph;
  try {
    const result = await session.run('MATCH (n) RETURN count(n) AS count');
    graph = result.records[0].get('count').toNumber();
  } finally {
    await session.close();
  }
  return { postgres, mongo, bucket, keys: keys.sort(), elastic, graph };
}
async function rejectWithoutPersistence(env, owner, url, expected = 400) {
  const before = await footprint(env);
  const response = await owner(
    'POST',
    '/documents/import-web',
    {
      url,
      title: 'web rejection probe',
      visibility: 'TEAM',
      team: 'quality',
    },
    expected,
  );
  const after = await footprint(env);
  assert.deepEqual(
    after,
    before,
    'Failed capture must not write metadata/tasks/outbox/body/assets/originals',
  );
  return {
    url,
    httpStatus: expected,
    sanitizedMessage: response.message,
    noPersistenceChanges: true,
    before,
    after,
  };
}
module.exports = { actorsFor, footprint, rejectWithoutPersistence };
