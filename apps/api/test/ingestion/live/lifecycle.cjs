const assert = require('node:assert/strict');
const { createDocument, publish, heads } = require('./corpus.cjs');
const { digest } = require('../protocol/validate.cjs');
const { eventually } = require('../acceptance/environment.cjs');
const { rejectReparse } = require('../acceptance/parse-review.cjs');

async function lifecycle(env, actors, bindings, record = () => {}) {
  const events = [];
  const remember = (event) => {
    events.push(event);
    record(event);
  };
  const ask = async (actor, question) =>
    actor('POST', '/rag/answer', { question, topK: 5 }, 201);
  const privateDoc = bindings.find((b) => b.id === '08-private');
  for (const role of ['owner', 'admin']) {
    const result = await ask(actors[role], '澜港私有审计核验口令是什么？');
    assert.equal(result.status, 'answered');
    assert.ok(result.answer.includes('CY-VERIFY-6382'));
    assert.ok(
      result.citations.some((c) => c.documentId === privateDoc.documentId),
    );
    remember({
      case: role + '-private-positive',
      passed: true,
      response: result,
    });
  }
  const outsider = await ask(
    actors.outsider,
    '2026年11月6日澜港项目当前批准预算是多少？',
  );
  assert.equal(outsider.status, 'insufficient');
  assert.equal(outsider.contexts.length, 0);
  remember({
    case: 'outsider-negative',
    passed: true,
    response: outsider,
  });

  const body = '# 霁湾版本验收\n\n霁湾验收批次QX-731现行结算件数为43件。';
  const original = {
    id: 'lifecycle',
    file: 'lifecycle.md',
    bytes: Buffer.from(body),
    body,
    team: 'quality',
    visibility: 'TEAM',
    sha256: digest(body),
  };
  let document = await createDocument(actors, original);
  const route = '/documents/' + document.id;
  const draft = await ask(
    actors.reader,
    '霁湾验收批次QX-731现行结算件数是多少？',
  );
  assert.equal(draft.status, 'insufficient');
  assert.ok(!draft.answer.includes('43件'));
  remember({
    case: 'draft-not-indexed',
    passed: true,
    response: draft,
  });
  await publish(env, actors, document);
  const first = await ask(
    actors.reader,
    '霁湾验收批次QX-731现行结算件数是多少？',
  );
  assert.equal(first.status, 'answered');
  assert.ok(first.answer.includes('43件'));
  const firstHeads = await heads(env, document.id);
  await actors.owner('POST', route + '/rebuild-indexes', {}, 403);
  await actors.admin('POST', route + '/rebuild-indexes', {}, 202);
  await eventually(
    async () => {
      const current = await heads(env, document.id);
      return (
        current.length === 3 &&
        current.every(
          (h) =>
            h.generation &&
            h.generation !==
              firstHeads.find((x) => x.pipeline === h.pipeline).generation,
        )
      );
    },
    'new rebuild generations',
    300000,
  );
  const rebuilt = await ask(
    actors.reader,
    '霁湾验收批次QX-731现行结算件数是多少？',
  );
  assert.equal(rebuilt.status, 'answered');
  assert.ok(rebuilt.answer.includes('43件'));
  remember({
    case: 'rebuild-keeps-evidence',
    passed: true,
    before: firstHeads,
    after: await heads(env, document.id),
    response: rebuilt,
  });
  document = await actors.owner('GET', route, undefined, 200);
  // Existing helper checks candidate-only storage and no published revision replacement.
  const expected =
    (actor) =>
    async (method, path, data, status = 200) =>
      actor(method, path, data, status);
  await rejectReparse(
    { owner: expected(actors.owner), reader: expected(actors.reader) },
    document,
    route,
  );
  remember({ case: 'unadopted-candidate-isolated', passed: true });
  await actors.owner(
    'PUT',
    route + '/content',
    { markdown: body.replace('43件', '71件') },
    200,
  );
  document = await actors.owner('GET', route, undefined, 200);
  await publish(env, actors, document);
  const revised = await ask(
    actors.reader,
    '霁湾验收批次QX-731现行结算件数是多少？',
  );
  assert.equal(revised.status, 'answered');
  assert.ok(revised.answer.includes('71件'));
  assert.ok(!JSON.stringify(revised).includes('43件'));
  remember({
    case: 'approved-new-version-hides-old',
    passed: true,
    response: revised,
  });
  await actors.owner('DELETE', route, undefined, 204);
  await actors.owner('GET', route, undefined, 404);
  const deleted = await ask(
    actors.reader,
    '霁湾验收批次QX-731现行结算件数是多少？',
  );
  assert.equal(deleted.status, 'insufficient');
  assert.ok(!JSON.stringify(deleted).includes('71件'));
  await eventually(
    async () =>
      (await heads(env, document.id)).every(
        (h) => h.deleted && !h.generation,
      ),
    'deletion tombstones',
    90000,
  );
  remember({
    case: 'deletion-removes-answer-evidence',
    passed: true,
    response: deleted,
  });
  return events;
}
module.exports = { lifecycle };
