const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createDocument,
  publish,
  sourceReadback,
} = require('./corpus.cjs');
const { digest } = require('../protocol/validate.cjs');
const doc = {
  id: 'one',
  bytes: Buffer.from('# 标题\n\n事实'),
  body: '# 标题\n\n事实',
  file: 'documents/one.md',
  team: 'quality',
  visibility: 'PRIVATE',
  sha256: digest('# 标题\n\n事实'),
};

test('corpus creation sends only document bytes and metadata then checks async ready/body', async () => {
  const calls = [];
  const document = {
    id: 'uuid',
    status: 'DRAFT',
    parseStatus: 'READY',
    content: { markdown: doc.body + '\n' },
    ingestion: { task: { state: 'completed' } },
  };
  const actors = {
    owner: async (method, route, data) => {
      calls.push({ method, route, data });
      return method === 'POST' ? { id: 'uuid' } : document;
    },
  };
  assert.equal(await createDocument(actors, doc), document);
  const form = calls[0].data;
  assert.deepEqual(
    [...form.keys()],
    ['file', 'title', 'team', 'visibility'],
  );
  assert.equal(await form.get('file').text(), doc.body);
  assert.equal(form.get('visibility'), 'PRIVATE');
  document.content.markdown = 'altered';
  await assert.rejects(createDocument(actors, doc));
});

test('publish waits for three heads of the exact revision and does not absorb HTTP failures', async () => {
  const calls = [];
  const actors = {
    owner: async (...x) => calls.push(x),
    admin: async (...x) => calls.push(x),
  };
  const heads = ['search', 'rag', 'kg'].map((p) => ({
    pipeline: p,
    generation: p,
    deleted: false,
    version: 2,
  }));
  const env = { source: { query: async () => heads } };
  assert.deepEqual(
    await publish(env, actors, { id: 'uuid', version: 2 }),
    heads,
  );
  assert.deepEqual(
    calls.map((c) => [c[0], c[1], c[3]]),
    [
      ['POST', '/documents/uuid/submit-review', 201],
      ['POST', '/documents/uuid/review', 201],
    ],
  );
  actors.admin = async () => {
    throw Error('HTTP 403');
  };
  await assert.rejects(
    publish(env, actors, { id: 'uuid', version: 2 }),
    /HTTP 403/,
  );
});

test('source readback checks actual object bytes and Mongo body, preserving ES provenance', async () => {
  const document = {
    id: 'uuid',
    version: 1,
    contentId: 'content',
    storageKey: 'object',
    content: { markdown: doc.body },
  };
  const env = {
    db: {
      collection: () => ({
        findOne: async () => ({ markdown: doc.body }),
      }),
    },
    elastic: {
      search: async () => ({
        hits: {
          hits: [
            {
              _id: 'c',
              _source: {
                content: doc.body,
                ingestion: {
                  ranges: [{ start: 0, end: doc.body.length }],
                },
                version: 1,
              },
            },
          ],
        },
      }),
    },
    source: { query: async () => [] },
  };
  const actors = { owner: async () => doc.bytes };
  const result = await sourceReadback(env, actors, doc, document);
  assert.equal(result.originalSha256, doc.sha256);
  assert.equal(result.chunks[0].ingestion.ranges[0].end, doc.body.length);
  actors.owner = async () => Buffer.from('wrong');
  await assert.rejects(sourceReadback(env, actors, doc, document));
});
