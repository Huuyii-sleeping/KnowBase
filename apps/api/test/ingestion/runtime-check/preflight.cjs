const { digest } = require('../protocol/validate.cjs');
const MAX_BYTES = 1024 * 1024;
function endpoint(value) {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('Invalid service endpoint');
  return url;
}
async function probe(url, options = {}, request = fetch) {
  const selected = endpoint(url);
  const result = { endpointSha256: digest(selected.href) };
  try {
    const response = await request(selected.href, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    result.httpStatus = response.status;
    if (!response.ok) return { ...result, status: 'http-error' };
    const reader = response.body?.getReader();
    if (!reader) return { ...result, status: 'empty-response' };
    const parts = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.length;
        if (bytes > MAX_BYTES) {
          await reader.cancel();
          return { ...result, status: 'response-too-large' };
        }
        parts.push(Buffer.from(part.value));
      }
    } finally {
      reader.releaseLock();
    }
    return {
      ...result,
      status: 'responded',
      body: JSON.parse(Buffer.concat(parts).toString('utf8')),
    };
  } catch (error) {
    const code = error?.cause?.code || error?.code;
    const known = [
      'ECONNREFUSED',
      'ECONNRESET',
      'ENOTFOUND',
      'EAI_AGAIN',
      'ETIMEDOUT',
      'UND_ERR_CONNECT_TIMEOUT',
      'CERT_HAS_EXPIRED',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
    ];
    return {
      ...result,
      status:
        error instanceof SyntaxError
          ? 'invalid-json'
          : 'request-or-read-failed',
      failureClass: known.includes(code)
        ? code
        : error?.name === 'TimeoutError'
          ? 'timeout'
          : 'unclassified',
    };
  }
}

async function preflight(protocol, env, identities, request = fetch) {
  const models = protocol.identities;
  const defaults = {
    MINERU_BASE_URL: 'http://127.0.0.1:8000',
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    BGE_RERANK_URL: 'http://127.0.0.1:18081',
    DEEPSEEK_BASE_URL: 'https://api.deepseek.com',
  };
  const urls = Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [
      key,
      endpoint(env[key] || fallback),
    ]),
  );
  const get = (base, route) =>
    new URL(base.href.replace(/\/+$/, '') + route).href;
  const checks = [];
  const add = (name, passed, details) =>
    checks.push({ name, passed, ...details });
  add(
    'mineru-local-identity',
    identities.mineru?.status === 'matched',
    identities.mineru || { status: 'not-measured' },
  );
  add(
    'bge-local-identity',
    identities.bge?.status === 'matched',
    identities.bge || { status: 'not-measured' },
  );
  for (const [key, expected] of [
    ['DEEPSEEK_MODEL', models.answer.requestedModel],
    ['CHAT_MODEL_PROVIDER', 'deepseek'],
    ['RAG_RERANKER', 'bge'],
  ])
    add('configuration-' + key, !env[key] || env[key] === expected, {
      configured: Boolean(env[key]),
      matches: !env[key] || env[key] === expected,
    });
  const mineru = await probe(
    get(urls.MINERU_BASE_URL, '/openapi.json'),
    {},
    request,
  );
  add(
    'mineru-tasks-api',
    mineru.status === 'responded' &&
      Boolean(mineru.body?.paths?.['/v1/tasks']),
    {
      status: mineru.status,
      endpointSha256: mineru.endpointSha256,
      httpStatus: mineru.httpStatus,
      failureClass: mineru.failureClass,
    },
  );
  const ollama = await probe(
    get(urls.OLLAMA_BASE_URL, '/api/tags'),
    {},
    request,
  );
  for (const [name, expected] of [
    [
      protocol.configuration.OLLAMA_EMBEDDING_MODEL,
      models.embedding.expectedDigest,
    ],
    [protocol.configuration.OLLAMA_KG_MODEL, models.kg.expectedDigest],
  ]) {
    const tag = ollama.body?.models?.find((m) => m.name === name);
    add(
      'ollama-' + name,
      ollama.status === 'responded' && tag?.digest === expected,
      {
        status: ollama.status,
        expectedDigest: expected,
        actualDigest: tag?.digest || null,
        endpointSha256: ollama.endpointSha256,
        failureClass: ollama.failureClass,
      },
    );
  }
  const bge = await probe(
    get(urls.BGE_RERANK_URL, '/health'),
    {},
    request,
  );
  add(
    'bge-health',
    bge.status === 'responded' &&
      bge.body?.ready === true &&
      bge.body?.model === 'BAAI/bge-reranker-v2-m3',
    {
      status: bge.status,
      endpointSha256: bge.endpointSha256,
      httpStatus: bge.httpStatus,
      failureClass: bge.failureClass,
    },
  );
  if (!env.DEEPSEEK_API_KEY?.trim())
    add('answer-model-discovery', false, { status: 'missing-key' });
  else {
    const discovery = await probe(
      get(urls.DEEPSEEK_BASE_URL, '/models'),
      {
        headers: {
          Authorization: 'Bearer ' + env.DEEPSEEK_API_KEY.trim(),
        },
      },
      request,
    );
    const found =
      Array.isArray(discovery.body?.data) &&
      discovery.body.data.some(
        (m) => m.id === models.answer.requestedModel,
      );
    add(
      'answer-model-discovery',
      discovery.status === 'responded' && found,
      {
        status: discovery.status,
        requestedModel: models.answer.requestedModel,
        listed: Boolean(found),
        endpointSha256: discovery.endpointSha256,
        httpStatus: discovery.httpStatus,
        failureClass: discovery.failureClass,
      },
    );
  }
  return {
    schema: 'ingestion-model-preflight-v1',
    createdAt: new Date().toISOString(),
    status: checks.every((c) => c.passed)
      ? 'services-preflight-passed'
      : 'blocked-runtime',
    checks,
    modelEvaluation: 'not-run',
    acceptance: 'not-verified',
    unassessed: [
      'same-process-weight-binding',
      'actual-answer-response-identity',
      'resource-and-isolation-manifest',
      'generation-lifecycle',
      'question-quality',
    ],
  };
}
module.exports = { probe, preflight, endpoint };
