const { randomUUID } = require('node:crypto');
const {
  load,
  shadow,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { hashText } = shadow('shadow-contract');
async function document(r) {
  const { Document } = load('documents/entities/document.entity.js');
  return r.source.getRepository(Document).save({
    id: randomUUID(),
    title: 'M2 fixture',
    fileName: 'fixture.md',
    mimeType: 'text/markdown',
    storageKey: randomUUID(),
    contentId: randomUUID(),
    uploaderId: 'fixture',
    status: 'PUBLISHED',
    parseStatus: 'READY',
    version: 1,
    permissions: { visibility: 'PUBLIC' },
  });
}
function chunks(doc, spaceId, count = 3) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${doc.id}:v${doc.version}:c${i}`,
    documentId: doc.id,
    version: doc.version,
    chunkIndex: i,
    content: `真实迁移证据 ${i}`,
    retrievalText: `文档：M2 fixture\n\n真实迁移证据 ${i}`,
    embedding: i % 2 ? [0, 1] : [1, 0],
    metadata: {
      strategy: 'm2-fixture',
      contentHash: hashText(`真实迁移证据 ${i}`),
      headingPath: [],
      ranges: [],
      embeddingFingerprint: spaceId,
    },
  }));
}
async function stage(r, doc, rows, generation = randomUUID()) {
  const activated = await r.builds.build(
    doc,
    'rag',
    (g) => r.gateway.stageChunks(doc.id, g, rows, doc),
    (g) => r.gateway.discardGeneration('rag', g),
    { generation, contentId: doc.contentId },
  );
  return {
    activated,
    generation,
    snapshot: {
      documentId: doc.id,
      version: doc.version,
      contentId: doc.contentId,
      generation,
    },
  };
}
module.exports = { document, chunks, stage };
