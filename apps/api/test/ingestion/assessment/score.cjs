const assert = require('node:assert/strict');
const { scoreQuestion } = require('./question-score.cjs');
const key = (r) => `${r.repeat}:${r.id}`;

function score(dataset, observations, reviews = []) {
  assert.equal(observations.schema, 'ingestion-quality-observations-v1');
  assert.deepEqual(
    observations.dataset,
    dataset.identity,
    'Wrong frozen dataset',
  );
  assert.ok(
    ['actual-http', 'synthetic-test'].includes(observations.origin),
  );
  const ids = new Set(dataset.questions.map((q) => q.id));
  const forbiddenSpans = [
    ...new Set(dataset.questions.flatMap((q) => q.forbiddenAnswerSpans)),
  ];
  const records = new Map(),
    reviewed = new Map();
  for (const record of observations.records) {
    assert.ok(
      ids.has(record.id) &&
        Number.isInteger(record.repeat) &&
        record.repeat >= 1 &&
        record.repeat <= dataset.protocol.quality.repeats,
      'Unknown question or repeat',
    );
    assert.ok(!records.has(key(record)), 'Duplicate observation');
    for (const stage of ['retrieval', 'answer'])
      assert.ok(
        ['ok', 'error'].includes(record[stage]?.status),
        'Invalid request status',
      );
    records.set(key(record), record);
  }
  for (const review of reviews) {
    assert.ok(
      records.has(key(review)) && !reviewed.has(key(review)),
      'Orphan or duplicate review',
    );
    reviewed.set(key(review), review);
  }
  const repeats = [];
  for (
    let repeat = 1;
    repeat <= dataset.protocol.quality.repeats;
    repeat++
  ) {
    const rows = dataset.questions.map((q) => ({
      ...scoreQuestion(
        q,
        records.get(`${repeat}:${q.id}`),
        reviewed.get(`${repeat}:${q.id}`),
        dataset.documents,
        dataset.protocol.quality.queryTopK,
        forbiddenSpans,
      ),
      repeat,
    }));
    const summarize = (rows) => {
      const answered = rows.filter((r) => r.expectedStatus === 'answered');
      const insufficient = rows.filter(
        (r) => r.expectedStatus === 'insufficient',
      );
      const rate = (xs, f) => ({
        numerator: xs.filter(f).length,
        denominator: xs.length,
        rate: xs.length ? xs.filter(f).length / xs.length : null,
      });
      return {
        cases: rows.length,
        observed: rows.filter((r) => r.observed).length,
        answerableCompleteAndSupported: rate(
          answered,
          (r) => r.completeSupported,
        ),
        insufficientCorrect: rate(
          insufficient,
          (r) => r.completeSupported,
        ),
        requiredEvidenceGroupRecallAt5: rate(
          answered,
          (r) => r.coverage.all,
        ),
        meanReciprocalRankAt5: answered.length
          ? answered.reduce((n, r) => n + r.coverage.reciprocalRank, 0) /
            answered.length
          : null,
      };
    };
    const summary = summarize(rows),
      floors = dataset.protocol.quality.floors;
    repeats.push({
      repeat,
      summary,
      byCategory: Object.fromEntries(
        [...new Set(rows.map((r) => r.category))].map((category) => [
          category,
          summarize(rows.filter((r) => r.category === category)),
        ]),
      ),
      questionGatesPassed:
        rows.every((r) => r.passed) &&
        summary.answerableCompleteAndSupported.rate >=
          floors.answerableCompleteAndSupportedRate &&
        summary.insufficientCorrect.rate >=
          floors.insufficientCorrectRate &&
        summary.requiredEvidenceGroupRecallAt5.rate >=
          floors.requiredEvidenceGroupRecallAt5,
      rows,
    });
  }
  return {
    schema: 'ingestion-quality-question-score-v1',
    origin: observations.origin,
    status:
      observations.records.length === 0
        ? 'not-run'
        : repeats.every((r) => r.questionGatesPassed)
          ? 'question-gates-passed'
          : 'incomplete-or-failed',
    // This scorer has no runtime or lifecycle observer and cannot close G1.
    acceptance: 'not-verified',
    unassessed: [
      'runtime-and-model-identities',
      'source-and-storage-digests',
      'generation-and-lifecycle-gates',
      'paired-non-regression',
    ],
    repeats,
  };
}
module.exports = { score, scoreQuestion };
