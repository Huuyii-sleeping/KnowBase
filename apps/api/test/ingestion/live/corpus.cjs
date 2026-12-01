const assert = require('node:assert/strict');
const { digest } = require('../protocol/validate.cjs');
const { eventually } = require('../acceptance/environment.cjs');

async function createDocument(actors, doc) {
  const upload = new FormData();
  upload.set('file', new Blob([doc.bytes]), doc.file.split('/').at(-1));
  upload.set('title', doc.body.split('\n')[0].replace(/^#+\s*/, ''));
  upload.set('team', doc.team);
  upload.set('visibility', doc.visibility);
  const created = await actors.owner('POST', '/documents', upload, 201);
  let document;
  await eventually(
    async () => {
      document = await actors.owner(
        'GET',
        '/documents/' + created.id,
        undefined,
        200,
      );
      if (
        ['failed', 'canceled', 'superseded', 'needs_review'].includes(
          document.ingestion?.task?.state,
        )
      )
        throw Error('Unexpected Markdown task state');
      return (
        document.parseStatus === 'READY' &&
        document.content &&
        document.ingestion?.task?.state === 'completed'
      );
    },
    'Markdown parse ' + doc.id,
    120000,
  );
  assert.equal(document.status, 'DRAFT');
  assert.equal(document.content.markdown.trim(), doc.body.trim());
  return document;
}
async function heads(env, id) {
  return env.source.query(
    'SELECT pipeline,generation,version,deleted FROM kh_index_head WHERE document_id=$1 ORDER BY pipeline',
    [id],
  );
}
async function publish(env, actors, document) {
  const route = '/documents/' + document.id;
  await actors.owner('POST', route + '/submit-review', {}, 201);
  await actors.admin('POST', route + '/review', { approved: true }, 201);
  await eventually(
    async () => {
      const current = await heads(env, document.id);
      return (
        current.length === 3 &&
        current.every(
          (h) =>
            h.generation && !h.deleted && h.version === document.version,
        )
      );
    },
    'published generations',
    300000,
  );
  return heads(env, document.id);
}
async function sourceReadback(env, actors, original, document) {
  const bytes = await actors.owner(
    'GET',
    '/storage/object?key=' + encodeURIComponent(document.storageKey),
    undefined,
    200,
  );
  assert.equal(digest(bytes), original.sha256);
  const stored = await env.db
    .collection('document_content')
    .findOne({ contentId: document.contentId });
  assert.equal(stored.markdown, document.content.markdown);
  const items = await env.elastic.search({
    index: 'acceptance_chunks',
    size: 100,
    query: { term: { document_id: document.id } },
  });
  return {
    id: original.id,
    documentId: document.id,
    version: document.version,
    contentId: document.contentId,
    originalSha256: digest(bytes),
    bodySha256: digest(stored.markdown),
    markdown: stored.markdown,
    heads: await heads(env, document.id),
    chunks: items.hits.hits.map((h) => ({
      id: h._id,
      content: h._source.content,
      ingestion: h._source.ingestion,
      version: h._source.version,
    })),
  };
}
module.exports = { createDocument, heads, publish, sourceReadback };
