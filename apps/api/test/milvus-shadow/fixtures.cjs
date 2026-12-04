const assert = require('node:assert/strict');
async function seedDocument(r, s, uploaderId, visibility = 'PUBLIC') {
  await r.source.query(
    `INSERT INTO kh_document(id,title,file_name,mime_type,storage_key,content_id,uploader_id,status,version,permissions,team)
    VALUES($1::uuid,'M1 fixture','fixture.md','text/markdown',$1::text,$2,$3,'PUBLISHED',$4,$5,'A')
    ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,content_id=EXCLUDED.content_id,status='PUBLISHED',permissions=EXCLUDED.permissions`,
    [
      s.documentId,
      s.contentId,
      uploaderId,
      s.version,
      JSON.stringify({ visibility }),
    ],
  );
  await r.source.query(
    `INSERT INTO kh_index_head(document_id,pipeline,version,generation) VALUES($1,'rag',$2,$3)
    ON CONFLICT(document_id,pipeline) DO UPDATE SET version=EXCLUDED.version,generation=EXCLUDED.generation,deleted=false`,
    [s.documentId, s.version, s.generation],
  );
}
async function seedChunks(r, rows) {
  const {
    load,
  } = require('../../../../tools/modernization/shadow-runtime.cjs');
  const { ElasticsearchSchema } = load(
    'pipeline/vector-index/elasticsearch-schema.js',
  );
  await new ElasticsearchSchema(
    r.es,
    'unused_metadata',
    r.config.esIndex,
    r.config.dimensions,
  ).chunks();
  const result = await r.es.bulk({
    refresh: true,
    operations: rows.flatMap((c) => [
      { index: { _index: r.config.esIndex, _id: c.physicalId } },
      {
        document_id: c.documentId,
        document_version: c.version,
        generation_id: c.generation,
        chunk_index: c.chunkIndex,
        content: c.content,
        embedding: c.embedding,
        ingestion: {
          contentHash: c.contentHash,
          embeddingFingerprint: c.embeddingSpaceId,
        },
      },
    ]),
  });
  assert.equal(result.errors, false);
}

module.exports = { seedDocument, seedChunks };
