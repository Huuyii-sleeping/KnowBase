const fs = require('node:fs/promises');
const pathModule = require('node:path');
const assert = require('node:assert/strict');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { sha } = require('../vector-migration/quote-coverage-input.cjs');
const { parentChunks } = require('./memory-source.cjs');
async function prepare(options = {}) {
  const path = options.corpus || 'benchmarks/parent-context-v1/corpus.json';
  const bytes = await fs.readFile(path);
  const corpus = JSON.parse(bytes);
  const { ConfigService } = apiRequire('@nestjs/config');
  const { MarkdownChunkerService } = load(
    'pipeline/chunk/markdown-chunker.service.js',
  );
  const chunker = new MarkdownChunkerService(
    new ConfigService({
      RAG_CHUNK_SIZE: corpus.chunkSize,
      RAG_CHUNK_OVERLAP: corpus.chunkOverlap,
    }),
  );
  const documents = await Promise.all(
    corpus.documents.map(async (doc) => {
      const text = doc.file
        ? await fs.readFile(
            pathModule.join(pathModule.dirname(path), doc.file),
            'utf8',
          )
        : doc.text;
      if (doc.sha256) assert.equal(sha(text), doc.sha256);
      return { ...doc, text, chunks: await chunker.splitStructured(text) };
    }),
  );
  const cases = corpus.cases.map((q) => {
    const doc = documents.find((d) => d.id === q.document);
    const index = doc.chunks.findIndex((c) => c.content.includes(q.anchor));
    assert.ok(index >= 0, q.id);
    const item = {
      documentId: doc.id,
      documentVersion: 1,
      chunkId: `${doc.id}:v1:c${index}:frozen`,
      chunkIndex: index,
      sourceReference: {
        version: 1,
        generation: 'frozen',
        contentId: 'body-' + doc.id,
        chunkIndex: index,
      },
      title: doc.title,
      content: doc.chunks[index].content,
      category: null,
      team: null,
      tags: [],
      sources: ['semantic'],
      score: 1,
      rerankScore: 1,
      keywordScore: null,
      semanticScore: 1,
    };
    return { ...q, primary: [item] };
  });
  if (options.legacy) {
    const oldPath = 'reports/modernization-m2/fullchain-acceptance/report.json';
    const oldBytes = await fs.readFile(oldPath);
    const baseline = JSON.parse(
      await fs.readFile(
        'docs/baselines/modernization-m2-fullchain-2026-12-03.json',
      ),
    );
    assert.equal(sha(oldBytes), baseline.rawReportSha256);
    const vectors = JSON.parse(
      await fs.readFile('reports/modernization-m1/2026-12-02/vectors.json'),
    );
    const legacy = JSON.parse(
      await fs.readFile('benchmarks/rag-modernization-v1/legacy32.json'),
    );
    documents.push(...vectors.documents);
    for (const [position, row] of JSON.parse(oldBytes).records.entries()) {
      const q = legacy.cases.find((q) => q.id === row.queryId);
      cases.push({
        ...q,
        id: 'legacy-' + position + '-' + q.id,
        primary: row.trace.reranked,
        evidence: q.evidence,
      });
    }
  }
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const context = new (load(
    'answer/answer-context.service.js',
  ).AnswerContextService)(prompts);
  const { AnswerParentContextService } = load(
    'answer/answer-parent-context.service.js',
  );
  const rows = [];
  for (const q of cases) {
    const primary = context.build(q.question, q.primary);
    for (const policy of options.policies || ['child', 'fixed', 'dynamic']) {
      const source = {
        neighbors: async (anchor) => parentChunks(anchor, documents, policy),
      };
      const builder = new AnswerParentContextService(context, source);
      const result =
        policy === 'child'
          ? primary
          : await builder.build(q.question, q.primary, undefined);
      assert.deepEqual(
        result.items.slice(0, primary.items.length),
        primary.items,
      );
      const evidence = (q.evidence || []).map((e) =>
        typeof e === 'string' ? { document: q.document, quote: e } : e,
      );
      const covered = evidence.filter((e) =>
        result.items.some(
          (item) =>
            item.title === documents.find((d) => d.id === e.document)?.title &&
            item.content?.includes(e.quote),
        ),
      ).length;
      rows.push({
        id: q.id,
        policy,
        question: q.question,
        expectedStatus: q.status,
        facts: q.facts,
        evidence,
        items: result.items,
        prompt: result.prompt,
        promptBytes: result.promptBytes,
        primaryCount: primary.items.length,
        added: result.items.length - primary.items.length,
        evidenceCount: evidence.length,
        covered,
        fullEvidence: evidence.length ? covered === evidence.length : null,
      });
    }
  }
  return {
    rows,
    corpusSha256: sha(bytes),
    corpusSynthetic: corpus.synthetic,
    prompts,
    documents,
  };
}
module.exports = { prepare };
