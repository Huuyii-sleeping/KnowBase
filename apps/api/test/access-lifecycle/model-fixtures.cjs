// Deterministic providers exercise authorization and state, never model quality.
function vector() {
  return [1, ...Array(767).fill(0)];
}
function graphFixture(text) {
  const seed = text.match(/GateSeed-[a-z0-9-]+/)?.[0];
  const target = text.match(/GateTarget-[a-z0-9-]+/)?.[0];
  return seed && target
    ? {
        entities: [seed, target].map((name) => ({ name, type: 'fixture' })),
        relations: [{ source: seed, target, type: 'fixture-link' }],
      }
    : { entities: [], relations: [] };
}
function answerFixture(items) {
  const quote = items[0]?.content?.trim();
  if (!quote) throw Error('Model fixture requires actual selected evidence');
  return JSON.stringify({
    status: 'answered',
    claims: [{ text: quote, evidence: [{ sourceId: 'S1', quote }] }],
  });
}
module.exports = { vector, graphFixture, answerFixture };
