// Creates the same real 768-D vectors for both databases using a pinned local model.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { load, apiRequire } = require('./shadow-runtime.cjs');
const digest =
  '0a109f422b47e3a30ba2b10eca18548e944e8a23073ee3f3e947efcf3c45e59f';
const fixturePath = path.resolve(
  __dirname,
  '../../benchmarks/rag-modernization-v1/legacy32.json',
);
async function prepare(output) {
  const tags = await (
    await fetch('http://127.0.0.1:11434/api/tags', {
      signal: AbortSignal.timeout(5000),
    })
  ).json();
  if (
    !tags.models?.some(
      (model) =>
        model.name === 'nomic-embed-text:latest' && model.digest === digest,
    )
  )
    throw new Error(
      'Pinned local embedding model missing; no automatic download or provider fallback',
    );
  const bytes = await fs.readFile(fixturePath);
  if (
    createHash('sha256').update(bytes).digest('hex') !==
    '1ad3b43f251bfe5aa14fb7a25306d7b3cfa3652ae0534b98b976e19054ca7175'
  )
    throw new Error('Frozen fixture drift');
  const corpus = JSON.parse(bytes);
  const { ConfigService } = apiRequire('@nestjs/config');
  const { MarkdownChunkerService } = load(
    'pipeline/chunk/markdown-chunker.service.js',
  );
  const { RagChunkTextService } = load(
    'pipeline/chunk/rag-chunk-text.service.js',
  );
  const { EmbeddingService } = load('pipeline/embedding/embedding.service.js');
  const config = new ConfigService({
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    OLLAMA_EMBEDDING_MODEL: 'nomic-embed-text',
    EMBEDDING_PROVIDER: 'ollama',
    EMBEDDING_MODEL_REVISION: digest,
    RAG_EMBEDDING_DIMENSIONS: 768,
    RAG_EMBEDDING_CONCURRENCY: 1,
    RAG_EMBEDDING_BATCH_SIZE: 16,
  });
  const chunker = new MarkdownChunkerService(config),
    text = new RagChunkTextService(chunker, config),
    embedding = new EmbeddingService(config);
  const documents = [];
  for (const doc of corpus.documents) {
    const chunks = text.forChunks(
      await chunker.splitStructured(doc.text),
      doc.title,
    );
    const vectors = await embedding.embedDocuments(
      chunks.map((chunk) => chunk.retrievalText),
    );
    documents.push({
      ...doc,
      documentId: randomUUID(),
      contentId: randomUUID(),
      generation: randomUUID(),
      chunks: chunks.map((chunk, index) => ({
        ...chunk,
        embedding: vectors[index],
      })),
    });
  }
  const queries = [];
  for (const item of corpus.cases)
    queries.push({
      ...item,
      vector: await embedding.embedQuery(item.question),
    });
  await fs.writeFile(
    output,
    JSON.stringify({
      schema: 'm1-local-embedding-v1',
      sourceSha256: createHash('sha256').update(bytes).digest('hex'),
      model: 'nomic-embed-text',
      revision: digest,
      spaceId: embedding.fingerprint,
      dimensions: 768,
      chunkStrategy: chunker.strategy,
      documents,
      queries,
      paidModelCalls: 0,
    }),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      documents: documents.length,
      chunks: documents.reduce((n, d) => n + d.chunks.length, 0),
      queries: queries.length,
      spaceId: embedding.fingerprint,
      paidModelCalls: 0,
    }),
  );
}
if (require.main === module) {
  if (process.argv.length !== 3)
    throw new Error(
      'Usage: node tools/modernization/prepare-m1-fixture.cjs OUTPUT.json',
    );
  prepare(process.argv[2]).catch((e) => {
    console.error(e.name, 'M1 local vector fixture preparation failed');
    process.exitCode = 1;
  });
}
module.exports = { prepare };
