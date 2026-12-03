function normalize(text) {
  return (text || '').replace(/\s+/g, '').toLowerCase();
}
function evidenceCovered(item, hits, ids) {
  return item.evidence.map((e) =>
    hits.some(
      (h) =>
        h.documentId === ids.get(e.document) && h.content?.includes(e.quote),
    ),
  );
}
function recordMetrics(record, item, documents) {
  const trace = record.trace || {},
    response = record.response || {},
    ids = new Map(documents.map((d) => [d.id, d.documentId])),
    byId = new Map(documents.map((d) => [d.documentId, d]));
  const context = trace.context?.items || [],
    selected = trace.reranked || [];
  const citations = response.citations || [];
  const citationMembership = citations.every((c) => {
    if (typeof c.sourceId !== 'string' || !/^S[1-9]\d*$/.test(c.sourceId))
      return false;
    const index = Number(c.sourceId.slice(1)) - 1,
      h = context[index],
      doc = byId.get(c.documentId);
    return (
      h &&
      doc &&
      h.chunkId === c.chunkId &&
      h.documentId === c.documentId &&
      c.sourceReference?.generation === doc.generation &&
      c.sourceReference?.contentId === doc.contentId &&
      c.sourceReference?.version === 1 &&
      c.quotes?.length &&
      c.quotes.every(
        (q) => typeof q === 'string' && !!q && h.content?.includes(q),
      )
    );
  });
  const answerFacts = item.facts.map((f) =>
    normalize(response.answer).includes(normalize(f)),
  );
  return {
    round: record.round,
    backend: record.backend,
    queryId: record.queryId,
    httpStatus: record.httpStatus,
    status: response.status,
    expectedStatus: item.status,
    statusMatches: response.status === item.status,
    bgeActual: !!trace.bge && trace.bgeSelected === true,
    mergedCount: trace.merged?.length || 0,
    mergedChunkIds: (trace.merged || []).map((h) => h.chunkId),
    selectedChunkIds: selected.map((h) => h.chunkId),
    contextChunkIds: context.map((h) => h.chunkId),
    recallEvidence: evidenceCovered(
      item,
      (trace.recalls || []).flatMap((recall) => recall.items || []),
      ids,
    ),
    mergedEvidence: evidenceCovered(item, trace.merged || [], ids),
    rerankedEvidence: evidenceCovered(item, selected, ids),
    contextEvidence: evidenceCovered(item, context, ids),
    citationMembership,
    answeredHasCitations:
      response.status !== 'answered' || citations.length > 0,
    answerFacts,
    allLiteralFacts: answerFacts.every(Boolean),
    generationOutcome: trace.generation?.outcome,
    generationAttempts: trace.generation?.attempts?.length || 0,
    elapsedMs: record.elapsedMs,
    promptBytes: trace.context?.promptBytes || 0,
    semanticVerdict: 'pending-human-review',
  };
}
function pairedMetrics(records, cases, documents) {
  const rows = records.map((r) =>
      recordMetrics(
        r,
        cases.find((c) => c.id === r.queryId),
        documents,
      ),
    ),
    pairs = [];
  for (const round of [1, 2, 3])
    for (const item of cases) {
      const a = rows.find(
        (r) =>
          r.round === round &&
          r.queryId === item.id &&
          r.backend === 'elasticsearch',
      );
      const b = rows.find(
        (r) =>
          r.round === round && r.queryId === item.id && r.backend === 'milvus',
      );
      if (!a || !b) continue;
      pairs.push({
        round,
        queryId: item.id,
        sameSelected:
          JSON.stringify(a.selectedChunkIds) ===
          JSON.stringify(b.selectedChunkIds),
        sameContext:
          JSON.stringify(a.contextChunkIds) ===
          JSON.stringify(b.contextChunkIds),
        evidenceGained: b.contextEvidence.filter(
          (v, i) => v && !a.contextEvidence[i],
        ).length,
        evidenceLost: a.contextEvidence.filter(
          (v, i) => v && !b.contextEvidence[i],
        ).length,
        esStatus: a.status,
        milvusStatus: b.status,
      });
    }
  return { rows, pairs };
}
module.exports = { recordMetrics, pairedMetrics };
