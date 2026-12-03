// Keep failure codes, never external error bodies or candidate text in errors.
async function traceBgeScore(original, args, trace) {
  const started = performance.now();
  try {
    const result = await original(...args);
    if (trace)
      trace.bge = {
        model: 'BAAI/bge-reranker-v2-m3',
        elapsedMs: performance.now() - started,
        scores: [...result],
      };
    return result;
  } catch (error) {
    if (trace)
      trace.bgeFailure = {
        reason: [
          'runtime_busy',
          'timeout',
          'unavailable',
          'invalid_response',
          'request_too_large',
        ].includes(error?.reason)
          ? error.reason
          : 'unknown_error',
        elapsedMs: performance.now() - started,
      };
    throw error;
  }
}
module.exports = { traceBgeScore };
