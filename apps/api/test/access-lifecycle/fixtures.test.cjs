const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { vector, graphFixture, answerFixture } = require('./model-fixtures.cjs');
test('fixtures form a nonzero vector and a nonempty graph from explicit source names', () => {
  assert.equal(vector().length, 768);
  assert.equal(Math.hypot(...vector()), 1);
  const graph = graphFixture('GateSeed-one links GateTarget-one.');
  assert.equal(graph.entities.length, 2);
  assert.deepEqual(graph.relations, [
    { source: 'GateSeed-one', target: 'GateTarget-one', type: 'fixture-link' },
  ]);
  assert.deepEqual(graphFixture('No explicit graph'), {
    entities: [],
    relations: [],
  });
});
test('answer fixture quotes actual selected evidence and refuses missing evidence', () => {
  const output = JSON.parse(answerFixture([{ content: 'actual evidence' }]));
  assert.equal(output.claims[0].evidence[0].quote, 'actual evidence');
  assert.throws(() => answerFixture([]), /actual selected evidence/);
  assert.throws(
    () => answerFixture([{ content: ' ' }]),
    /actual selected evidence/,
  );
});
test('test application cannot start without a private IPC channel', () => {
  const child = spawnSync(
    process.execPath,
    [path.join(__dirname, 'test-app.cjs')],
    { encoding: 'utf8', timeout: 15000 },
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /requires private IPC/);
});
