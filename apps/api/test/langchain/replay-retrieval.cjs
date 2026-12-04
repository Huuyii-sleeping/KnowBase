const assert = require('node:assert/strict');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
const { sha } = require('../vector-migration/quote-coverage-input.cjs');
async function replayRetrieval(records, corpus) {
  const { toSearchDocument, fromSearchDocument } = load(
    'search/langchain/search-document.js',
  );
  const { HybridSearchRetriever } = load(
    'search/langchain/hybrid-search-retriever.js',
  );
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const context = new (load(
    'answer/answer-context.service.js',
  ).AnswerContextService)(prompts);
  const citations = new (load(
    'answer/answer-citation.service.js',
  ).AnswerCitationService)();
  const rows = [];
  for (const record of records) {
    const question = corpus.cases.find((q) => q.id === record.queryId).question;
    const before = record.trace.reranked;
    const documents = await new HybridSearchRetriever(
      { search: async () => ({ items: before }) },
      5,
    ).invoke(question);
    const restored = documents.map(fromSearchDocument);
    assert.deepEqual(restored, before);
    const a = context.build(question, before),
      b = context.build(question, restored);
    assert.deepEqual(a, b);
    const response = record.response;
    assert.deepEqual(
      citations.build(response.answer, b.items, record.trace.generation.claims),
      citations.build(response.answer, a.items, record.trace.generation.claims),
    );
    for (const item of record.trace.context.items)
      assert.deepEqual(fromSearchDocument(toSearchDocument(item)), item);
    rows.push({
      round: record.round,
      queryId: record.queryId,
      backend: record.backend,
      contextSha256: sha(JSON.stringify(a)),
      equal: true,
    });
  }
  return rows;
}
module.exports = { replayRetrieval };
