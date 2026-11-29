const { test } = require('node:test');
const assert = require('node:assert/strict');
const { footprint, rejectWithoutPersistence } = require('./rejection.cjs');

function fixture() {
  const state = { postgres: 0, mongo: 0, keys: [], elastic: 0, graph: 0 };
  let closed = 0;
  const env = {
    source: { query: async () => [{ documents: state.postgres }] },
    db: {
      collection: () => ({ countDocuments: async () => state.mongo }),
    },
    objects: {
      bucketExists: async () => true,
      async *listObjectsV2() {
        for (const name of state.keys) yield { name };
      },
    },
    elastic: {
      indices: { exists: async () => true },
      count: async () => ({ count: state.elastic }),
    },
    graph: {
      session: () => ({
        run: async () => ({
          records: [{ get: () => ({ toNumber: () => state.graph }) }],
        }),
        close: async () => {
          closed++;
        },
      }),
    },
  };
  return { env, state, closed: () => closed };
}

test('rejection records unchanged footprints and the sanitized HTTP response', async () => {
  const { env, state, closed } = fixture();
  state.keys = ['z', 'a'];
  const result = await rejectWithoutPersistence(
    env,
    async (...args) => {
      assert.deepEqual(args, [
        'POST',
        '/documents/import-web',
        {
          url: 'http://127.0.0.1/',
          title: 'web rejection probe',
          visibility: 'TEAM',
          team: 'quality',
        },
        400,
      ]);
      return { message: '网页抓取失败' };
    },
    'http://127.0.0.1/',
  );
  assert.equal(result.noPersistenceChanges, true);
  assert.equal(result.sanitizedMessage, '网页抓取失败');
  assert.deepEqual(result.before, result.after);
  assert.deepEqual(result.after.keys, ['a', 'z']);
  assert.equal(closed(), 2);
});

for (const store of ['postgres', 'mongo', 'keys', 'elastic', 'graph']) {
  test(`a leaked ${store} write fails rejection acceptance`, async () => {
    const { env, state } = fixture();
    await assert.rejects(
      rejectWithoutPersistence(
        env,
        async () => {
          state[store] = store === 'keys' ? ['leaked-snapshot'] : 1;
          return { message: 'rejected' };
        },
        'http://127.0.0.1/',
      ),
      /Failed capture must not write/,
    );
  });
}

test('unexpected HTTP failures propagate and graph sessions close on query failure', async () => {
  const { env, closed } = fixture();
  await assert.rejects(
    rejectWithoutPersistence(
      env,
      async () => {
        throw Error('unexpected HTTP 201');
      },
      'http://127.0.0.1/',
    ),
    /unexpected HTTP 201/,
  );
  const session = env.graph.session();
  session.run = async () => {
    throw Error('graph unavailable');
  };
  env.graph.session = () => session;
  await assert.rejects(footprint(env), /graph unavailable/);
  assert.equal(closed(), 2);
});

test('absent object bucket and search indices are represented without reads', async () => {
  const { env } = fixture();
  env.objects.bucketExists = async () => false;
  env.objects.listObjectsV2 = () => {
    throw Error('must not list');
  };
  env.elastic.indices.exists = async () => false;
  env.elastic.count = async () => {
    throw Error('must not count');
  };
  const result = await footprint(env);
  assert.equal(result.bucket, false);
  assert.deepEqual(result.keys, []);
  assert.deepEqual(result.elastic, {
    acceptance_documents: null,
    acceptance_chunks: null,
  });
});
