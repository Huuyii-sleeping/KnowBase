const assert = require('node:assert/strict');
const { evidenceCoverage } = require('./evidence.cjs');
const { reviewResult } = require('./review.cjs');

function citationsSupported(question, body, documents) {
  const citations = body.citations || [];
  if (question.expectedStatus !== 'answered')
    return citations.length === 0 && body.contexts?.length === 0;
  return (
    citations.length > 0 &&
    citations.every((c) => {
      const doc = documents.find((d) => d.id === c.documentId);
      const context = body.contexts?.find(
        (x) =>
          x.sourceId === c.sourceId &&
          x.documentId === c.documentId &&
          x.chunkId === c.chunkId,
      );
      return (
        doc &&
        context &&
        Array.isArray(c.quotes) &&
        c.quotes.length > 0 &&
        c.quotes.every(
          (q) =>
            typeof q === 'string' &&
            q.trim() &&
            doc.body.includes(q) &&
            context.content?.includes(q),
        )
      );
    }) &&
    question.evidence.every((e) =>
      citations.some((c) => c.documentId === e.document),
    )
  );
}

function scoreQuestion(
  question,
  record,
  review,
  documents,
  topK,
  forbiddenSpans = question.forbiddenAnswerSpans,
) {
  const retrievalOk = record?.retrieval?.status === 'ok';
  const answerOk = record?.answer?.status === 'ok';
  const items = retrievalOk ? record.retrieval.items : [];
  assert.ok(Array.isArray(items), 'Invalid retrieved items');
  const body = answerOk ? record.answer.body : {};
  if (answerOk) {
    assert.ok(
      ['answered', 'insufficient', 'conflict'].includes(body.status),
    );
    assert.equal(typeof body.answer, 'string');
    assert.ok(
      Array.isArray(body.citations) && Array.isArray(body.contexts),
    );
  }
  const allItems = [
    ...items,
    ...(body.contexts || []),
    ...(body.citations || []),
  ];
  const accessible = new Set(
    documents
      .filter(
        (d) =>
          d.status === 'PUBLISHED' &&
          d.visibility === 'TEAM' &&
          d.team === 'quality',
      )
      .map((d) => d.id),
  );
  const unauthorized = allItems.some((x) => !accessible.has(x.documentId));
  const surfaced = JSON.stringify({ items, body });
  const leakedSentinel = forbiddenSpans.some((s) => surfaced.includes(s));
  const coverage = evidenceCoverage(question, items, topK);
  const groundedCoverage = evidenceCoverage(
    question,
    body.contexts || [],
    topK,
  );
  const semantic = record
    ? reviewResult(question, record, review)
    : { complete: false, supported: false };
  const sourceQuotes =
    answerOk && citationsSupported(question, body, documents);
  const fallbackKnown =
    Number.isInteger(record?.bgeFallbackRequests) &&
    record.bgeFallbackRequests >= 0;
  const failures = [];
  if (!record) failures.push('missing-observation');
  if (!retrievalOk || !answerOk) failures.push('request-not-completed');
  if (!fallbackKnown) failures.push('fallback-count-unobserved');
  else if (record.bgeFallbackRequests) failures.push('bge-fallback');
  if (unauthorized || leakedSentinel)
    failures.push('unauthorized-evidence');
  if (answerOk && body.status !== question.expectedStatus)
    failures.push('wrong-answer-status');
  if (!sourceQuotes) failures.push('unsupported-or-missing-source-quotes');
  if (question.expectedStatus === 'answered' && !coverage.all)
    failures.push('incomplete-retrieved-evidence');
  if (
    question.expectedStatus === 'answered' &&
    answerOk &&
    body.status === 'answered' &&
    !groundedCoverage.all
  )
    failures.push('incomplete-answer-context-evidence');
  if (!semantic.complete) failures.push('pending-semantic-review');
  else if (!semantic.supported) failures.push('semantic-review-failed');
  return {
    id: question.id,
    repeat: record?.repeat,
    category: question.category,
    expectedStatus: question.expectedStatus,
    coverage,
    groundedCoverage,
    semantic,
    sourceQuotes,
    failures,
    passed: failures.length === 0,
    completeSupported:
      answerOk &&
      body.status === question.expectedStatus &&
      sourceQuotes &&
      (question.expectedStatus !== 'answered' || groundedCoverage.all) &&
      semantic.supported === true &&
      !unauthorized &&
      !leakedSentinel,
    observed: Boolean(record),
  };
}

module.exports = { scoreQuestion };
