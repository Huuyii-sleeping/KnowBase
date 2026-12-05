const assert = require('node:assert/strict');
const { test } = require('node:test');
const { saveAdministrator } = require('../../scripts/bootstrap-admin.cjs');

function clientWith(rowCounts) {
  const operations = [];
  return {
    operations,
    async query(sql, parameters) {
      operations.push({ sql, parameters });
      return { rowCount: rowCounts.get(sql.split(' ')[0]) ?? 0 };
    },
  };
}

test('creates the first administrator under a transaction and binds values', async () => {
  const client = clientWith(new Map());
  await saveAdministrator(client, 'owner', 'password-hash');
  assert.deepEqual(
    client.operations.map(({ sql }) => sql.split(' ')[0]),
    ['BEGIN', 'LOCK', 'UPDATE', 'SELECT', 'INSERT', 'COMMIT'],
  );
  assert.deepEqual(client.operations[4].parameters, ['owner', 'password-hash']);
});

test('rotates the historical initializer and refuses to overwrite existing administrators', async () => {
  const seeded = clientWith(new Map([['UPDATE', 1]]));
  await saveAdministrator(seeded, 'admin', 'password-hash');
  assert.deepEqual(
    seeded.operations.map(({ sql }) => sql.split(' ')[0]),
    ['BEGIN', 'LOCK', 'UPDATE', 'COMMIT'],
  );

  const configured = clientWith(new Map([['SELECT', 1]]));
  await assert.rejects(
    () => saveAdministrator(configured, 'admin', 'password-hash'),
    /already exists/,
  );
  assert.equal(configured.operations.at(-1).sql, 'ROLLBACK');
});
