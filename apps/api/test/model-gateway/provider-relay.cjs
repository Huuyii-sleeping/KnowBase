const { createServer } = require('node:http');
const {
  evaluationTransport,
} = require('../ingestion/answer-output/evaluation-transport.cjs');
// The shared paid-run guard lives at the provider boundary, after LiteLLM routing.
async function providerRelay({
  baseURL,
  apiKey,
  budget,
  output,
  fetcher = fetch,
}) {
  const endpoint = baseURL.replace(/\/+$/, '') + '/chat/completions';
  const transport = evaluationTransport({ baseURL, budget, output, fetcher });
  const server = createServer(async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      let data = '';
      for await (const part of req) {
        data += part;
        if (Buffer.byteLength(data) > 1024 * 1024)
          throw Error('Request too large');
      }
      const response = await transport(endpoint, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + apiKey,
          'content-type': 'application/json',
        },
        body: data,
        signal: controller.signal,
        redirect: 'error',
      });
      if (response.ok) {
        const body = await response.clone().json();
        if (body.model !== 'deepseek-flash')
          budget.halt('unexpected-returned-model');
      }
      // No supplier error body crosses the relay, and no retry-after is invented.
      res.writeHead(response.status, {
        'content-type': 'application/json',
        ...(response.headers.get('retry-after')
          ? { 'retry-after': response.headers.get('retry-after') }
          : {}),
      });
      res.end(
        response.ok
          ? await response.text()
          : JSON.stringify({
              error: { message: 'Evaluation provider stopped' },
            }),
      );
    } catch {
      res.writeHead(503, {
        'content-type': 'application/json',
        'retry-after': '10',
      });
      res.end(
        JSON.stringify({ error: { message: 'Evaluation provider stopped' } }),
      );
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
module.exports = { providerRelay };
