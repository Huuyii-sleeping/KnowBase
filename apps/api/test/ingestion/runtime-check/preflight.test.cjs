const { test } = require('node:test');
const assert = require('node:assert/strict');
const { preflight, probe, endpoint } = require('./preflight.cjs');
const protocol = require('../../../../../benchmarks/ingestion-acceptance-v1/protocol.json');
const identities = {
  mineru: { status: 'matched' },
  bge: { status: 'matched' },
};
function service(url) {
  if (url.endsWith('/openapi.json')) return { paths: { '/v1/tasks': {} } };
  if (url.endsWith('/api/tags'))
    return {
      models: [
        {
          name: protocol.configuration.OLLAMA_EMBEDDING_MODEL,
          digest: protocol.identities.embedding.expectedDigest,
        },
        {
          name: protocol.configuration.OLLAMA_KG_MODEL,
          digest: protocol.identities.kg.expectedDigest,
        },
      ],
    };
  if (url.endsWith('/health'))
    return { ready: true, model: 'BAAI/bge-reranker-v2-m3' };
  return { data: [{ id: protocol.identities.answer.requestedModel }] };
}
const response = (v) => new Response(JSON.stringify(v), { status: 200 });

test('service probes validate exact model digests and Tasks API without generation or acceptance claims', async () => {
  const calls = [];
  const r = await preflight(
    protocol,
    {
      DEEPSEEK_API_KEY: 'LOCAL_SECRET',
      DEEPSEEK_BASE_URL: 'https://private-endpoint.test/v1',
    },
    identities,
    async (url, options) => {
      calls.push({ url, options });
      return response(service(url));
    },
  );
  assert.equal(r.status, 'services-preflight-passed');
  assert.equal(r.acceptance, 'not-verified');
  assert.equal(r.modelEvaluation, 'not-run');
  assert.equal(calls.length, 4);
  assert.equal(
    calls.at(-1).url,
    'https://private-endpoint.test/v1/models',
  );
  assert.equal(
    calls.at(-1).options.headers.Authorization,
    'Bearer LOCAL_SECRET',
  );
  assert.ok(
    calls.every((c) => c.options.redirect === 'error' && c.options.signal),
  );
  assert.ok(!JSON.stringify(r).includes('LOCAL_SECRET'));
  assert.ok(!JSON.stringify(r).includes('private-endpoint.test'));
});

test('missing credentials never makes an authenticated discovery call', async () => {
  const calls = [];
  const r = await preflight(protocol, {}, identities, async (url) => {
    calls.push(url);
    return response(service(url));
  });
  assert.equal(r.status, 'blocked-runtime');
  assert.equal(calls.length, 3);
  assert.equal(r.checks.at(-1).status, 'missing-key');
});

test('health alone, wrong aliases, wrong model digests and absent local identity block quality runs', async () => {
  for (const env of [
    { DEEPSEEK_MODEL: 'deepseek-flash' },
    { RAG_RERANKER: 'rule' },
    { CHAT_MODEL_PROVIDER: 'ollama' },
  ]) {
    const r = await preflight(
      protocol,
      { ...env, DEEPSEEK_API_KEY: 'secret' },
      identities,
      async (url) => response(service(url)),
    );
    assert.equal(r.status, 'blocked-runtime');
  }
  for (const suffix of [
    '/health',
    '/models',
    '/api/tags',
    '/openapi.json',
  ]) {
    const r = await preflight(
      protocol,
      { DEEPSEEK_API_KEY: 'secret' },
      identities,
      async (url) => response(url.endsWith(suffix) ? {} : service(url)),
    );
    assert.equal(r.status, 'blocked-runtime');
  }
  const missing = await preflight(
    protocol,
    { DEEPSEEK_API_KEY: 'secret' },
    {},
    async (url) => response(service(url)),
  );
  assert.equal(missing.status, 'blocked-runtime');
});

test('private exception/HTTP bodies are never copied into diagnostics', async () => {
  for (const request of [
    async () => {
      throw Error('Bearer SECRET https://private.example');
    },
    async () => new Response('SECRET', { status: 401 }),
    async () => new Response('SECRET', { status: 200 }),
    async () => new Response('x'.repeat(1024 * 1024 + 1)),
  ]) {
    const r = await preflight(
      protocol,
      { DEEPSEEK_API_KEY: 'SECRET' },
      identities,
      request,
    );
    assert.equal(r.status, 'blocked-runtime');
    assert.ok(!JSON.stringify(r).includes('SECRET'));
    assert.ok(!JSON.stringify(r).includes('private.example'));
  }
});

test('credential-bearing and non-HTTP endpoints are rejected before any request', async () => {
  for (const value of [
    'file:///etc/passwd',
    'https://user:secret@example.com',
    'https://example.com/?key=secret',
    'https://example.com/#secret',
  ])
    assert.throws(() => endpoint(value));
  let calls = 0;
  await assert.rejects(
    preflight(
      protocol,
      { BGE_RERANK_URL: 'file:///tmp' },
      identities,
      async () => {
        calls++;
      },
    ),
    /Invalid service endpoint/,
  );
  assert.equal(calls, 0);
});

test('response reader failures are bounded and classified without raw exception data', async () => {
  const r = await probe(
    'https://public.example/',
    {},
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(Error('SECRET'));
          },
        }),
      ),
  );
  assert.equal(r.status, 'request-or-read-failed');
  assert.ok(!JSON.stringify(r).includes('SECRET'));
});
