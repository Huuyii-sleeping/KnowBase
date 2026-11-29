const { AsyncLocalStorage } = require('node:async_hooks');
const { createHash, randomUUID } = require('node:crypto');
const { appendFileSync } = require('node:fs');
const hash = (s) => createHash('sha256').update(s).digest('hex');

function installTelemetry({
  Hybrid,
  Bge,
  answerOrigin,
  output,
  fetcher = fetch,
}) {
  const scope = new AsyncLocalStorage();
  const emit = (event) =>
    appendFileSync(
      output,
      JSON.stringify({
        at: new Date().toISOString(),
        requestId: scope.getStore()?.id || null,
        ...event,
      }) + '\n',
    );
  const originalScore = Bge.prototype.score,
    originalRerank = Hybrid.prototype.rerank;
  Bge.prototype.score = async function (...args) {
    const state = scope.getStore();
    if (state) state.bgeAttempts++;
    try {
      const result = await originalScore.apply(this, args);
      if (state) state.bgeSuccesses++;
      return result;
    } finally {
      emit({ type: 'bge-attempt' });
    }
  };
  Hybrid.prototype.rerank = async function (query, candidates, options) {
    const state = scope.getStore(),
      before = state?.bgeSuccesses;
    const result = await originalRerank.call(
      this,
      query,
      candidates,
      options,
    );
    emit({
      type: 'rerank',
      candidates: candidates.length,
      mode: this.model.settings.mode,
      fallback:
        candidates.length > 0 && (!state || state.bgeSuccesses === before),
      items: result.map((item) => ({
        documentId: item.documentId,
        chunkId: item.chunkId,
      })),
    });
    return result;
  };
  const tracedFetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' || input instanceof URL
        ? input
        : input.url,
    );
    if (
      url.origin !== answerOrigin ||
      !url.pathname.endsWith('/chat/completions')
    )
      return fetcher(input, init);
    const started = performance.now();
    // Only synthetic evaluation messages are retained. Never copy HTTP headers or URLs.
    let body;
    try {
      body = JSON.parse(
        typeof init?.body === 'string'
          ? init.body
          : await input.clone().text(),
      );
    } catch {
      body = null;
    }
    const event = {
      type: 'answer-model',
      requestedModel: body?.model,
      messages: body?.messages,
      requestSha256: body ? hash(JSON.stringify(body)) : null,
      requestOptions: body
        ? {
            temperature: body.temperature,
            max_tokens: body.max_tokens,
            thinking: body.thinking,
          }
        : null,
    };
    try {
      const response = await fetcher(input, init);
      event.httpStatus = response.status;
      if (response.ok) {
        const clone = response.clone();
        const parts = [];
        let bytes = 0;
        for await (const part of clone.body) {
          bytes += part.length;
          if (bytes > 2 * 1024 * 1024)
            throw Error('model response budget');
          parts.push(Buffer.from(part));
        }
        event.response = JSON.parse(Buffer.concat(parts).toString('utf8'));
      } else event.error = 'http-error';
      return response;
    } catch (error) {
      event.error = 'request-or-response-failed';
      throw error;
    } finally {
      event.elapsedMs = performance.now() - started;
      emit(event);
    }
  };
  return {
    emit,
    fetch: tracedFetch,
    middleware(req, res, next) {
      const state = { id: randomUUID(), bgeAttempts: 0, bgeSuccesses: 0 };
      scope.run(state, () => {
        const route = req.path;
        emit({
          type: 'request-start',
          route,
        });
        res.once('finish', () =>
          emit({
            type: 'request-end',
            route,
            httpStatus: res.statusCode,
            inputSha256: hash(JSON.stringify(req.body || {})),
            bgeAttempts: state.bgeAttempts,
            bgeSuccesses: state.bgeSuccesses,
          }),
        );
        next();
      });
    },
  };
}
module.exports = { installTelemetry };
