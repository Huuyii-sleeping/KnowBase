const { digest } = require('../protocol/validate.cjs');

function evidenceCoverage(question, items, topK) {
  const ranked = items.slice(0, topK);
  const ranks = question.evidence.map((e) => {
    const i = ranked.findIndex(
      (item) =>
        item.documentId === e.document &&
        typeof item.content === 'string' &&
        item.content.includes(e.quote),
    );
    return i < 0 ? null : i + 1;
  });
  return {
    expected: ranks.length,
    matched: ranks.filter(Boolean).length,
    all: ranks.length > 0 && ranks.every(Boolean),
    // MRR measures the first relevant evidence hit; full coverage is separate.
    reciprocalRank: ranks.some(Boolean)
      ? 1 / Math.min(...ranks.filter(Boolean))
      : 0,
    ranks,
  };
}

function deliveryScore(documents, questions, deliveries) {
  const rows = questions.flatMap((question) =>
    question.evidence.map((e) => {
      const original = documents.find((d) => d.id === e.document);
      const output = deliveries.find((d) => d.id === e.document);
      const markdown = output?.parsed?.markdown || '';
      const chunks = output?.chunks || [];
      const sourceMatched = chunks.some(
        (chunk) =>
          chunk.content.includes(e.quote) &&
          chunk.ranges?.some(
            (range) =>
              Number.isInteger(range.start) &&
              Number.isInteger(range.end) &&
              range.start >= 0 &&
              range.end > range.start &&
              range.end <= markdown.length &&
              markdown.slice(range.start, range.end).includes(e.quote),
          ),
      );
      return {
        question: question.id,
        ...e,
        original: Boolean(original?.body.includes(e.quote)),
        parsed: markdown.includes(e.quote),
        sourceMatched,
      };
    }),
  );
  const integrity = documents.map((doc) => {
    const output = deliveries.find((d) => d.id === doc.id);
    return {
      id: doc.id,
      inputMatches: output?.inputSha256 === doc.sha256,
      ready: output?.parsed?.ready === true,
      validChunks:
        Boolean(output?.chunks?.length) &&
        output.chunks.every(
          (c) =>
            c.contentHash === digest(c.content) &&
            c.ranges?.length > 0 &&
            c.ranges.every(
              (r) =>
                Number.isInteger(r.start) &&
                Number.isInteger(r.end) &&
                r.start >= 0 &&
                r.end > r.start &&
                r.end <= output.parsed.markdown.length,
            ),
        ),
    };
  });
  return {
    integrity,
    evidence: rows,
    expected: rows.length,
    parsed: rows.filter((r) => r.parsed).length,
    sourceMatched: rows.filter((r) => r.sourceMatched).length,
    passed:
      rows.length > 0 &&
      rows.every((r) => r.original && r.parsed && r.sourceMatched) &&
      integrity.every((r) => r.inputMatches && r.ready && r.validChunks),
  };
}
module.exports = { evidenceCoverage, deliveryScore };
