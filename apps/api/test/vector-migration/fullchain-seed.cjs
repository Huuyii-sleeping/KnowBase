const { randomUUID } = require('node:crypto');
const { seedDocument } = require('../milvus-shadow/fixtures.cjs');
async function seedFullchain(runtime, data) {
  const userId = randomUUID();
  await runtime.source.query(
    "INSERT INTO kh_user(id,username,display_name,password_hash,role,team)VALUES($1::uuid,$1::text,'acceptance admin','unused','ADMIN','evaluation')",
    [userId],
  );
  const target = await runtime.switches.prepare(userId);
  for (const doc of data.documents) {
    const snapshot = {
      documentId: doc.documentId,
      version: 1,
      contentId: doc.contentId,
      generation: doc.generation,
    };
    await seedDocument(runtime, snapshot, userId);
    await runtime.source.query(
      'UPDATE kh_document SET title=$2,file_name=$3 WHERE id=$1',
      [doc.documentId, doc.title, doc.file],
    );
    await runtime.es.stageChunks(
      doc.documentId,
      doc.generation,
      doc.chunks.map((c, i) => ({
        id: `${doc.documentId}:v1:c${i}`,
        documentId: doc.documentId,
        version: 1,
        chunkIndex: i,
        content: c.content,
        retrievalText: c.retrievalText,
        embedding: c.embedding,
        metadata: {
          strategy: c.strategy,
          contentHash: c.contentHash,
          headingPath: c.headingPath,
          ranges: c.ranges,
          embeddingFingerprint: data.spaceId,
        },
      })),
    );
    await runtime.migration.backfill(doc.documentId, target.name);
  }
  return {
    user: {
      id: userId,
      username: userId,
      displayName: 'acceptance admin',
      role: 'ADMIN',
      team: 'evaluation',
    },
    target,
  };
}
module.exports = { seedFullchain };
