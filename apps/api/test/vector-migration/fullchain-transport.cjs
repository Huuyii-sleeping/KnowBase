const {
  evaluationTransport,
} = require('../ingestion/answer-output/evaluation-transport.cjs');
const {
  budgetError,
} = require('../ingestion/answer-output/request-budget.cjs');
function fullchainTransport({
  baseURL,
  bgeOrigin,
  localOrigin,
  budget,
  output,
  fetcher = fetch,
}) {
  const model = new URL(baseURL.replace(/\/+$/, '') + '/chat/completions');
  const guarded = evaluationTransport({ baseURL, budget, output, fetcher });
  return async (input, init) => {
    const url = new URL(
      typeof input === 'string' || input instanceof URL ? input : input.url,
    );
    if (url.href === model.href) {
      const response = await guarded(input, init);
      if (response.ok) {
        const body = await response.clone().json();
        if (body.model !== 'deepseek-flash') {
          budget.halt('unexpected-returned-model');
          throw budgetError('unexpected-returned-model');
        }
      }
      return response;
    }
    if (url.origin === bgeOrigin && url.pathname === '/rerank')
      return fetcher(input, init);
    if (url.origin === localOrigin && url.pathname === '/api/v1/rag/answer')
      return fetcher(input, init);
    throw budgetError('unexpected-fullchain-endpoint');
  };
}
module.exports = { fullchainTransport };
