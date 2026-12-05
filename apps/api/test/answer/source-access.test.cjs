// No external model calls: real PostgreSQL, Nest HTTP and SDK to a local server.
const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { DataSource } = require('typeorm');
const { ConfigService } = require('@nestjs/config');
const { Test } = require('@nestjs/testing');
const {
  DeliveryTestEnvironment,
  eventually,
} = require('../delivery/environment.cjs');
const { load } = require('../delivery/runtime.cjs');
const { Document } = load('documents/entities/document.entity.js');
const { User } = load('users/entities/user.entity.js');
const { DocumentAccessService } = load(
  'authorization/document-access.service.js',
);
const { AnswerSourceAccessStore } = load(
  'answer/answer-source-access.store.js',
);
const { AnswerSourceAccessService } = load(
  'answer/answer-source-access.service.js',
);
const { AnswerController } = load('answer/answer.controller.js');
const { AnswerRequestBudgetService } = load(
  'answer/answer-request-budget.service.js',
);
const { AnswerService } = load('answer/answer.service.js');
const { AnswerContextService } = load('answer/answer-context.service.js');
const { AnswerPromptService } = load('answer/answer-prompt.service.js');
const { AnswerGenerationService } = load('answer/answer-generation.service.js');
const { AnswerCitationService } = load('answer/answer-citation.service.js');
const { ChatModelService } = load('answer/chat-model.service.js');
const env = new DeliveryTestEnvironment();
let db, store, user;

before(
  async () => {
    await env.start();
    db = await new DataSource({
      type: 'postgres',
      url: env.databaseUrl,
      entities: [Document, User],
    }).initialize();
    user = await db.getRepository(User).save({
      username: 'reader',
      displayName: 'reader',
      passwordHash: 'unused',
      role: 'MEMBER',
      team: 'A',
    });
    store = new AnswerSourceAccessStore(
      db,
      new DocumentAccessService(db.getRepository(Document)),
    );
  },
  { timeout: 120000 },
);
after(async () => {
  try {
    if (db?.isInitialized) await db.destroy();
  } finally {
    await env.close();
  }
});

async function document() {
  return db.getRepository(Document).save({
    title: '审批规定',
    fileName: 'fixture.md',
    mimeType: 'text/markdown',
    fileSize: 10,
    storageKey: randomUUID(),
    contentId: randomUUID(),
    uploaderId: 'owner',
    status: 'PUBLISHED',
    parseStatus: 'READY',
    version: 1,
    permissions: { visibility: 'PUBLIC' },
  });
}
const revisions = (d) => [{ documentId: d.id, version: d.version }];

for (const kind of [
  'permissions',
  'delete',
  'version',
  'user-team',
  'user-disabled',
]) {
  test(
    `committed ${kind} stops held HTTP generation, aborts SDK and releases resources`,
    async () => {
      const d = await document();
      if (kind === 'user-team')
        await db
          .getRepository(Document)
          .update(d.id, { team: 'A', permissions: { visibility: 'TEAM' } });
      let calls = 0,
        aborted = 0,
        app,
        gateway;
      const upstream = createServer(async (req, res) => {
        for await (const _ of req) {
        }
        calls++;
        res.on('close', () => {
          if (!res.writableFinished) aborted++;
        });
      });
      await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
      try {
        const prompts = new AnswerPromptService();
        if (process.env.SOURCE_ACCESS_MODEL_PROVIDER === 'litellm') {
          const { startGateway } = require('../model-gateway/environment.cjs');
          gateway = await startGateway({
            upstream: `http://127.0.0.1:${upstream.address().port}/v1`,
            output: `reports/modernization-m3/source-access-${process.pid}-${kind}`,
          });
        }
        const model = new ChatModelService(
          new ConfigService({
            CHAT_MODEL_PROVIDER: gateway ? 'litellm' : 'deepseek',
            ...(gateway
              ? {
                  LITELLM_BASE_URL: gateway.origin + '/v1',
                  LITELLM_API_KEY: gateway.key,
                }
              : {}),
            DEEPSEEK_API_KEY: 'local-fixture-only',
            DEEPSEEK_BASE_URL: `http://127.0.0.1:${upstream.address().port}/v1`,
          }),
        );
        const service = new AnswerService(
          {
            retrieve: async () => ({
              items: [
                {
                  documentId: d.id,
                  documentVersion: 1,
                  chunkId: 'fixture',
                  title: d.title,
                  content: '申请需要主管审批。',
                  sources: ['semantic'],
                  score: 1,
                  rerankScore: 1,
                  tags: [],
                  category: null,
                  team: null,
                  keywordScore: null,
                  semanticScore: 1,
                },
              ],
              graphUsed: false,
            }),
          },
          new (load(
            'answer/answer-parent-context.service.js',
          ).AnswerParentContextService)(new AnswerContextService(prompts), {
            neighbors: async () => [],
          }),
          new AnswerGenerationService(model, prompts),
          new AnswerCitationService(),
          {
            startAnswerTrace: () => ({}),
            recordRetrieval() {},
            recordGrounding() {},
            recordGeneration() {},
            completeAnswer() {},
            failAnswer() {},
          },
          new AnswerSourceAccessService(store),
        );
        const module = await Test.createTestingModule({
          controllers: [AnswerController],
          providers: [
            { provide: AnswerService, useValue: service },
            {
              provide: AnswerRequestBudgetService,
              useValue: { reserve: async () => {} },
            },
          ],
        }).compile();
        app = module.createNestApplication({ logger: false });
        app.use((req, _res, next) => {
          req.user = user;
          next();
        });
        await app.listen(0, '127.0.0.1');
        const pending = fetch((await app.getUrl()) + '/rag/answer', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question: '申请需要谁审批？', topK: 5 }),
          signal: AbortSignal.timeout(5000),
        });
        await eventually(() => calls === 1, 'generation entered', 3000);
        // Mutation commits while generation is still pending: no long-held row lock.
        if (kind === 'delete') await db.getRepository(Document).delete(d.id);
        else if (kind === 'version')
          await db.getRepository(Document).update(d.id, { version: 2 });
        else if (kind === 'user-team')
          await db.getRepository(User).update(user.id, { team: 'B' });
        else if (kind === 'user-disabled')
          await db.getRepository(User).update(user.id, { active: false });
        else
          await db
            .getRepository(Document)
            .update(d.id, { permissions: { visibility: 'PRIVATE' } });
        const response = await pending;
        assert.equal(response.status, 409);
        const body = await response.json();
        assert.equal(body.code, 'ANSWER_SOURCE_CHANGED');
        for (const field of ['answer', 'contexts', 'citations'])
          assert.equal(Object.hasOwn(body, field), false);
        await eventually(() => aborted === 1, 'SDK socket aborted', 3000);
        assert.equal(calls, 1);
      } finally {
        await db
          .getRepository(User)
          .update(user.id, { team: 'A', active: true });
        if (app) await app.close();
        await gateway?.close();
        await new Promise((resolve) => {
          upstream.close(resolve);
          upstream.closeAllConnections();
        });
      }
    },
    {
      timeout:
        process.env.SOURCE_ACCESS_MODEL_PROVIDER === 'litellm' ? 120000 : 15000,
    },
  );
}

test('mutation lock wins: publication waits, then observes revocation and sends nothing', async () => {
  const d = await document();
  const writer = db.createQueryRunner();
  await writer.connect();
  await writer.startTransaction();
  let sent = false;
  try {
    await writer.query('SELECT id FROM kh_document WHERE id=$1 FOR UPDATE', [
      d.id,
    ]);
    const pending = store.publish(revisions(d), user, () => {
      sent = true;
    });
    let outcome;
    const settled = pending.then(
      () => {
        outcome = { sent: true };
      },
      (error) => {
        outcome = error;
      },
    );
    await eventually(
      async () => {
        const waiting = await db.query(
          'SELECT 1 FROM pg_locks WHERE NOT granted',
        );
        if (outcome)
          throw new Error(
            'publication unexpectedly settled: ' + JSON.stringify(outcome),
          );
        return waiting.length > 0;
      },
      'publication waiting for writer',
      800,
    );
    assert.equal(sent, false);
    await writer.query(
      "UPDATE kh_document SET permissions='{}'::jsonb WHERE id=$1",
      [d.id],
    );
    await writer.commitTransaction();
    await settled;
    assert.equal(outcome.code, 'ANSWER_SOURCE_CHANGED');
    assert.equal(sent, false);
  } finally {
    if (writer.isTransactionActive) await writer.rollbackTransaction();
    await writer.release();
  }
});

test('publication lock wins: response is published before the mutation commits', async () => {
  const d = await document();
  const events = [];
  let mutation;
  await store.publish(revisions(d), user, () => {
    events.push('send');
    mutation = db
      .getRepository(Document)
      .update(d.id, { permissions: { visibility: 'PRIVATE' } })
      .then(() => events.push('revoke-committed'));
  });
  await mutation;
  assert.deepEqual(events, ['send', 'revoke-committed']);
  await assert.rejects(store.validate(revisions(d), user), {
    code: 'ANSWER_SOURCE_CHANGED',
  });
});

test('publication error rolls back and releases locks without changing stored content', async () => {
  const d = await document();
  await assert.rejects(
    store.publish(revisions(d), user, () => {
      throw new Error('send failed');
    }),
    /send failed/,
  );
  await db.getRepository(Document).update(d.id, { title: 'still writable' });
  assert.equal(
    (await db.getRepository(Document).findOneBy({ id: d.id })).title,
    'still writable',
  );
});

test('all graph dependencies are checked, including a revoked non-first document', async () => {
  const a = await document(),
    b = await document();
  await db
    .getRepository(Document)
    .update(b.id, { permissions: { visibility: 'PRIVATE' } });
  let sent = false;
  await assert.rejects(
    store.publish([...revisions(a), ...revisions(b)], user, () => {
      sent = true;
    }),
    { code: 'ANSWER_SOURCE_CHANGED' },
  );
  assert.equal(sent, false);
});
