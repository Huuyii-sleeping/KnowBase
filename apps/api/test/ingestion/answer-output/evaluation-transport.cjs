const { appendFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { budgetError } = require('./request-budget.cjs');

function evaluationTransport({
  baseURL,
  budget,
  output,
  fetcher = fetch,
}) {
  const endpoint = new URL(
    baseURL.replace(/\/+$/, '') + '/chat/completions',
  );
  return async (input, init) => {
    const url = new URL(
      typeof input === 'string' || input instanceof URL
        ? input
        : input.url,
    );
    if (url.href !== endpoint.href)
      throw budgetError('unexpected-model-endpoint');
    let body;
    try {
      body = JSON.parse(
        typeof init?.body === 'string'
          ? init.body
          : await input.clone().text(),
      );
    } catch {
      throw budgetError('unreadable-model-request');
    }
    const reservation = budget.reserve(body);
    const event = {
      type: 'answer-model',
      at: new Date().toISOString(),
      requestedModel: body.model,
      messages: body.messages,
      requestSha256: createHash('sha256')
        .update(JSON.stringify(body))
        .digest('hex'),
      requestOptions: {
        thinking: body.thinking,
        max_tokens: body.max_tokens,
        temperature: body.temperature,
      },
    };
    const started = performance.now();
    let usage, failure;
    try {
      const response = await fetcher(input, init);
      event.httpStatus = response.status;
      if (response.ok) {
        const parts = [];
        let bytes = 0;
        for await (const part of response.clone().body) {
          bytes += part.length;
          if (bytes > 2 * 1024 * 1024)
            throw Error('Response budget exceeded');
          parts.push(Buffer.from(part));
        }
        event.response = JSON.parse(Buffer.concat(parts).toString('utf8'));
        usage = event.response.usage;
      } else {
        failure = 'model-http-error';
        event.error = failure;
      }
      return response;
    } catch (error) {
      failure = 'model-transport-or-response-error';
      event.error = failure;
      throw error;
    } finally {
      reservation.settle(usage, failure);
      event.elapsedMs = performance.now() - started;
      // Never store headers, URLs or provider error bodies.
      try {
        appendFileSync(output, JSON.stringify(event) + '\n');
      } catch (error) {
        budget.halt('telemetry-write-failed');
        throw error;
      }
    }
  };
}
module.exports = { evaluationTransport };
