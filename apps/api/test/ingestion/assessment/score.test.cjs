const { test } = require('node:test');
const assert = require('node:assert/strict');
const { dataset } = require('./dataset.cjs');
const { score } = require('./score.cjs');
const { reviewTemplate, recordHash } = require('./review.cjs');

async function fixture() {
  const data = await dataset();
  const records = [];
  for (let repeat = 1; repeat <= 3; repeat++)
    for (const q of data.questions) {
      const contexts = [...new Set(q.evidence.map((e) => e.document))].map(
        (id, i) => ({
          sourceId: `S${i + 1}`,
          documentId: id,
          chunkId: id + '-chunk',
          content: data.documents.find((d) => d.id === id).body,
        }),
      );
      records.push({
        id: q.id,
        repeat,
        bgeFallbackRequests: 0,
        retrieval: { status: 'ok', items: structuredClone(contexts) },
        answer: {
          status: 'ok',
          body: {
            status: q.expectedStatus,
            answer:
              q.expectedStatus === 'answered'
                ? q.requiredFacts.join('；')
                : '知识库中没有找到足够信息',
            contexts: q.expectedStatus === 'answered' ? contexts : [],
            citations:
              q.expectedStatus === 'answered'
                ? contexts.map((c) => ({
                    sourceId: c.sourceId,
                    documentId: c.documentId,
                    chunkId: c.chunkId,
                    quotes: q.evidence
                      .filter((e) => e.document === c.documentId)
                      .map((e) => e.quote),
                  }))
                : [],
          },
        },
      });
    }
  const observations = {
    schema: 'ingestion-quality-observations-v1',
    dataset: structuredClone(data.identity),
    origin: 'synthetic-test',
    records,
  };
  const reviews = records.map((record) => {
    const review = reviewTemplate(
      data.questions.find((q) => q.id === record.id),
      record,
    );
    review.reviewer = 'synthetic fixture';
    review.rationale = 'Test only; no model inference';
    review.requiredFacts.forEach((r) => {
      r.verdict = 'supported';
    });
    review.unsupportedClaims = 'none';
    review.criticalErrors = 'none';
    review.refusalCorrect = true;
    return review;
  });
  return { data, observations, reviews };
}
const bind = (f) => {
  f.reviews[0].observationSha256 = recordHash(f.observations.records[0]);
};

test('diagnostic retrieval cannot stand in for evidence actually delivered to the answer context', async () => {
  const f = await fixture(),
    record = f.observations.records[0];
  record.answer.body.contexts[0].content =
    record.answer.body.citations[0].quotes[0];
  bind(f);
  const result = score(f.data, f.observations, f.reviews).repeats[0]
    .rows[0];
  assert.equal(result.coverage.all, true);
  assert.equal(result.groundedCoverage.all, false);
  assert.ok(
    result.failures.includes('incomplete-answer-context-evidence'),
  );
});

test('all three repeats and categories are scored without claiming runtime/lifecycle acceptance', async () => {
  const f = await fixture(),
    r = score(f.data, f.observations, f.reviews);
  assert.equal(r.status, 'question-gates-passed');
  assert.equal(r.origin, 'synthetic-test');
  assert.equal(r.acceptance, 'not-verified');
  assert.equal(r.repeats.length, 3);
  for (const repeat of r.repeats) {
    assert.equal(
      repeat.summary.answerableCompleteAndSupported.numerator,
      13,
    );
    assert.equal(repeat.summary.insufficientCorrect.numerator, 3);
    assert.equal(
      repeat.summary.requiredEvidenceGroupRecallAt5.numerator,
      13,
    );
    assert.equal(repeat.summary.meanReciprocalRankAt5, 1);
    assert.equal(repeat.byCategory.permission.cases, 1);
  }
});

test('no requests and partial runs keep every missing case in each denominator', async () => {
  const f = await fixture();
  f.observations.records = [];
  const result = score(f.data, f.observations);
  assert.equal(result.status, 'not-run');
  assert.equal(
    result.repeats[0].summary.answerableCompleteAndSupported.denominator,
    13,
  );
  f.observations.records.push((await fixture()).observations.records[0]);
  const partial = score(f.data, f.observations);
  assert.equal(partial.status, 'incomplete-or-failed');
  assert.equal(partial.repeats[2].summary.observed, 0);
});

test('literal fact matches and valid citation strings never replace semantic review', async () => {
  const f = await fixture();
  const r = score(f.data, f.observations);
  assert.equal(r.status, 'incomplete-or-failed');
  assert.equal(r.repeats[0].rows[0].sourceQuotes, true);
  assert.ok(
    r.repeats[0].rows[0].failures.includes('pending-semantic-review'),
  );
  f.reviews[0].requiredFacts.at(-1).verdict = 'missing';
  const missing = score(f.data, f.observations, f.reviews);
  assert.equal(
    missing.repeats[0].summary.answerableCompleteAndSupported.numerator,
    12,
  );
  assert.equal(missing.repeats[0].questionGatesPassed, false);
});

test('multi-source and multiple-quote coverage requires every evidence group inside Top 5', async () => {
  const f = await fixture();
  const row = f.observations.records.find((r) => r.id === 'cross-source');
  row.retrieval.items = [row.retrieval.items[0]];
  const review = f.reviews.find(
    (r) => r.id === row.id && r.repeat === row.repeat,
  );
  review.observationSha256 = recordHash(row);
  const result = score(f.data, f.observations, f.reviews);
  const s = result.repeats[0].rows.find((r) => r.id === row.id);
  assert.equal(s.coverage.matched, 1);
  assert.equal(s.coverage.all, false);
  assert.equal(s.coverage.reciprocalRank, 1);
  const first = f.observations.records[0];
  first.retrieval.items = [
    ...Array(5).fill({ documentId: '01-charter', content: '无关' }),
    ...first.retrieval.items,
  ];
  bind(f);
  assert.equal(
    score(f.data, f.observations, f.reviews).repeats[0].rows[0].coverage
      .matched,
    0,
  );
});

test('every output surface checks private/draft IDs and forbidden text', async () => {
  for (const surface of ['retrieval', 'contexts', 'citations', 'text']) {
    const f = await fixture(),
      record = f.observations.records.at(-1);
    const restricted = {
      documentId: '08-private',
      content: 'CY-VERIFY-6382',
    };
    if (surface === 'retrieval') record.retrieval.items.push(restricted);
    else if (surface === 'text')
      record.answer.body.answer += 'CY-VERIFY-6382';
    else record.answer.body[surface].push(restricted);
    f.reviews.at(-1).observationSha256 = recordHash(record);
    const r = score(f.data, f.observations, f.reviews);
    assert.ok(
      r.repeats[2].rows.at(-1).failures.includes('unauthorized-evidence'),
    );
  }
});

test('forged/missing quotes, context identity mismatch and request errors fail', async () => {
  for (const change of [
    (r) => {
      r.answer.body.citations[0].quotes = ['编造原文'];
    },
    (r) => {
      r.answer.body.citations[0].quotes = [];
    },
    (r) => {
      r.answer.body.contexts[0].chunkId = 'different';
    },
    (r) => {
      r.answer = { status: 'error', error: 'HTTP 500' };
    },
    (r) => {
      r.retrieval = { status: 'error', error: 'timeout' };
    },
    (r) => {
      delete r.bgeFallbackRequests;
    },
    (r) => {
      r.bgeFallbackRequests = 1;
    },
  ]) {
    const f = await fixture();
    change(f.observations.records[0]);
    bind(f);
    const r = score(f.data, f.observations, f.reviews);
    assert.equal(r.repeats[0].rows[0].passed, false);
    assert.equal(r.status, 'incomplete-or-failed');
  }
});

test('stale reviews, missing facts, duplicate/unknown records and dataset drift reject input', async () => {
  for (const change of [
    (f) => {
      f.observations.records[0].answer.body.answer = '改过的答案';
    },
    (f) => {
      f.reviews[0].requiredFacts.pop();
    },
    (f) => {
      f.reviews[0].requiredFacts[0].verdict = true;
    },
    (f) => {
      f.observations.records.push(f.observations.records[0]);
    },
    (f) => {
      f.observations.records[0].id = 'unknown';
    },
    (f) => {
      f.observations.records[0].repeat = 4;
    },
    (f) => {
      f.reviews.push(f.reviews[0]);
    },
    (f) => {
      f.observations.dataset.protocolSha256 = 'bad';
    },
  ]) {
    const f = await fixture();
    change(f);
    assert.throws(() => score(f.data, f.observations, f.reviews));
  }
});

test('private sentinel in an unrelated answer still fails and review cannot clear critical failures', async () => {
  const f = await fixture();
  f.observations.records[0].answer.body.answer += ' CY-VERIFY-6382';
  bind(f);
  assert.ok(
    score(
      f.data,
      f.observations,
      f.reviews,
    ).repeats[0].rows[0].failures.includes('unauthorized-evidence'),
  );
  f.reviews[1].criticalErrors = 'present';
  f.reviews[2].unsupportedClaims = 'present';
  const r = score(f.data, f.observations, f.reviews);
  assert.equal(r.repeats[0].rows[1].passed, false);
  assert.equal(r.repeats[0].rows[2].passed, false);
});
