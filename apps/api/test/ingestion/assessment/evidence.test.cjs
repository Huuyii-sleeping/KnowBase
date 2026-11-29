const { test } = require('node:test');
const assert = require('node:assert/strict');
const { digest } = require('../protocol/validate.cjs');
const { deliveryScore } = require('./evidence.cjs');

function fixture() {
  const body = '## 付款\n\n金额-1250元，不得付款。';
  const documents = [{ id: 'one', body, sha256: digest(body) }];
  const questions = [
    {
      id: 'payment',
      evidence: [{ document: 'one', quote: '-1250元，不得付款' }],
    },
  ];
  const deliveries = [
    {
      id: 'one',
      inputSha256: digest(body),
      parsed: { markdown: body, ready: true },
      chunks: [
        {
          content: body.slice(7),
          contentHash: digest(body.slice(7)),
          ranges: [{ start: 7, end: body.length }],
        },
      ],
    },
  ];
  return { documents, questions, deliveries };
}
test('delivery requires input identity, parsed facts, hash and correct source ranges', () => {
  const f = fixture();
  assert.equal(
    deliveryScore(f.documents, f.questions, f.deliveries).passed,
    true,
  );
  for (const change of [
    (r) => {
      r[0].inputSha256 = 'wrong';
    },
    (r) => {
      r[0].parsed.ready = false;
    },
    (r) => {
      r[0].parsed.markdown = r[0].parsed.markdown.replace('-', '');
    },
    (r) => {
      r[0].chunks[0].contentHash = 'wrong';
    },
    (r) => {
      r[0].chunks[0].ranges = [];
    },
    (r) => {
      r[0].chunks[0].ranges = [{ start: 0, end: 5 }];
    },
    (r) => {
      r[0].chunks[0].ranges = [{ start: 0, end: 9999 }];
    },
    (r) => {
      r.length = 0;
    },
  ]) {
    const changed = fixture();
    change(changed.deliveries);
    assert.equal(
      deliveryScore(
        changed.documents,
        changed.questions,
        changed.deliveries,
      ).passed,
      false,
    );
  }
});
