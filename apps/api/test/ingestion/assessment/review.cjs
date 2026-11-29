const assert = require('node:assert/strict');
const { digest } = require('../protocol/validate.cjs');
const recordHash = (record) => digest(JSON.stringify(record));
function reviewTemplate(question, record) {
  return {
    id: question.id,
    repeat: record.repeat,
    observationSha256: recordHash(record),
    reviewer: '',
    rationale: '',
    requiredFacts: question.requiredFacts.map((fact) => ({
      fact,
      verdict: null,
    })),
    unsupportedClaims: null,
    criticalErrors: null,
    refusalCorrect: null,
  };
}
function reviewResult(question, record, review) {
  if (!review)
    return {
      complete: false,
      supported: false,
      critical: false,
      unsupported: false,
    };
  assert.equal(
    review.observationSha256,
    recordHash(record),
    'Review is stale or bound to different output',
  );
  assert.equal(review.id, question.id);
  assert.equal(review.repeat, record.repeat);
  assert.deepEqual(
    review.requiredFacts?.map((r) => r.fact),
    question.requiredFacts,
    'Review must account for every required fact in order',
  );
  assert.ok(
    review.requiredFacts.every((r) =>
      [null, 'supported', 'missing', 'contradicted'].includes(r.verdict),
    ),
    'Invalid fact verdict',
  );
  for (const k of ['unsupportedClaims', 'criticalErrors'])
    assert.ok(
      [null, 'none', 'present'].includes(review[k]),
      'Invalid semantic review',
    );
  assert.ok(
    [null, true, false].includes(review.refusalCorrect),
    'Invalid refusal review',
  );
  const complete =
    Boolean(review.reviewer?.trim() && review.rationale?.trim()) &&
    review.requiredFacts.every((r) => r.verdict !== null) &&
    review.unsupportedClaims !== null &&
    review.criticalErrors !== null &&
    (question.expectedStatus === 'answered' ||
      review.refusalCorrect !== null);
  return {
    complete,
    supported:
      complete &&
      review.requiredFacts.every((r) => r.verdict === 'supported') &&
      review.unsupportedClaims === 'none' &&
      review.criticalErrors === 'none' &&
      (question.expectedStatus === 'answered' ||
        review.refusalCorrect === true),
    critical: review.criticalErrors === 'present',
    unsupported: review.unsupportedClaims === 'present',
  };
}
module.exports = { recordHash, reviewTemplate, reviewResult };
