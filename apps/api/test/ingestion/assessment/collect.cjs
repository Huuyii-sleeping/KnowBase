const assert = require('node:assert/strict');

function documentMap(data, bindings) {
  const ids = new Set(data.documents.map((d) => d.id));
  assert.equal(
    bindings.length,
    ids.size,
    'All corpus documents require isolated bindings',
  );
  const map = new Map(),
    seen = new Set();
  for (const binding of bindings) {
    assert.ok(
      ids.has(binding.id) && !seen.has(binding.id),
      'Invalid/duplicate corpus binding',
    );
    assert.ok(
      typeof binding.documentId === 'string' &&
        binding.documentId.trim() &&
        !map.has(binding.documentId),
      'Invalid/duplicate actual document ID',
    );
    seen.add(binding.id);
    map.set(binding.documentId, binding.id);
  }
  return map;
}

/** Only question text and Top K enter the HTTP client. Gold stays in the scorer. */
async function collectQuestions(
  data,
  bindings,
  { request, fallbackCount, append, appendStage },
) {
  assert.equal(
    typeof appendStage,
    'function',
    'Durable per-request output writer is required',
  );
  const mapping = documentMap(data, bindings);
  const mapItem = (item) => ({
    ...item,
    actualDocumentId: item.documentId,
    documentId:
      mapping.get(item.documentId) || `unbound:${item.documentId}`,
  });
  const records = [];
  const observe = async () => {
    try {
      const count = await fallbackCount?.();
      return Number.isInteger(count) && count >= 0 ? count : null;
    } catch {
      return null;
    }
  };
  const call = async (route, payload, convert) => {
    const startedAt = new Date().toISOString(),
      started = performance.now();
    let raw, httpStatus;
    try {
      const response = await request('POST', route, payload);
      raw = response.body;
      httpStatus = response.httpStatus;
      assert.equal(httpStatus, 201, 'Unexpected HTTP status');
      return {
        status: 'ok',
        httpStatus,
        startedAt,
        elapsedMs: performance.now() - started,
        raw,
        ...convert(raw),
      };
    } catch {
      // Transport exceptions may include Authorization headers or private URLs.
      return {
        status: 'error',
        startedAt,
        elapsedMs: performance.now() - started,
        error: 'request-or-response-validation-failed',
        ...(Number.isInteger(httpStatus) ? { httpStatus } : {}),
        ...(raw === undefined ? {} : { raw }),
      };
    }
  };
  for (let repeat = 1; repeat <= data.protocol.quality.repeats; repeat++) {
    for (const question of data.questions) {
      const before = await observe();
      const retrieval = await call(
        '/search/hybrid',
        {
          query: question.question,
          topK: data.protocol.quality.queryTopK,
        },
        (raw) => {
          assert.ok(Array.isArray(raw.items));
          return { items: raw.items.map(mapItem) };
        },
      );
      await appendStage({
        id: question.id,
        repeat,
        stage: 'retrieval',
        observation: retrieval,
      });
      const answer = await call(
        '/rag/answer',
        {
          question: question.question,
          topK: data.protocol.quality.queryTopK,
        },
        (raw) => {
          assert.ok(
            Array.isArray(raw.contexts) && Array.isArray(raw.citations),
          );
          return {
            body: {
              ...raw,
              contexts: raw.contexts.map(mapItem),
              citations: raw.citations.map(mapItem),
            },
          };
        },
      );
      await appendStage({
        id: question.id,
        repeat,
        stage: 'answer',
        observation: answer,
      });
      const after = await observe();
      const record = {
        id: question.id,
        repeat,
        retrieval,
        answer,
        bgeFallbackRequests:
          before !== null && after !== null && after >= before
            ? after - before
            : null,
      };
      // Persist each completed pair before starting another; a crash leaves prior outputs intact.
      await append(record);
      records.push(record);
    }
  }
  return {
    schema: 'ingestion-quality-observations-v1',
    origin: 'actual-http',
    dataset: structuredClone(data.identity),
    records,
  };
}
module.exports = { collectQuestions, documentMap };
