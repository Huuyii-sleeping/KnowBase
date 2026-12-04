const assert = require('node:assert/strict');
const { load } = require('../../../../tools/modernization/shadow-runtime.cjs');
// Fixed-pool layer isolation: replace only persistence, reuse production section/policy logic.
function parentChunks(anchor, documents, policy) {
  const ref = anchor.sourceReference;
  if (!ref || anchor.sources.includes('graph')) return [];
  const doc = documents.find(
    (d) =>
      d.chunks[ref.chunkIndex]?.content === anchor.content &&
      d.title === anchor.title,
  );
  if (!doc) return [];
  const { parentSections } = load('pipeline/chunk/parent-sections.js');
  const { parentChunkIndexes } = load(
    'rag/parent-context/parent-chunk.types.js',
  );
  const parents = parentSections(
    anchor.documentId,
    ref.contentId,
    doc.text,
    doc.chunks,
  );
  const parent = parents[ref.chunkIndex];
  if (!parent) return [];
  const indexes =
    policy === 'fixed'
      ? parentChunkIndexes(parent, ref.chunkIndex)
      : Array.from(
          {
            length:
              Math.min(parent.lastChunk, ref.chunkIndex + 2) -
              Math.max(parent.firstChunk, ref.chunkIndex - 2) +
              1,
          },
          (_, i) => Math.max(parent.firstChunk, ref.chunkIndex - 2) + i,
        )
          .filter((i) => i !== ref.chunkIndex)
          .sort(
            (a, b) =>
              Math.abs(a - ref.chunkIndex) - Math.abs(b - ref.chunkIndex) ||
              b - a,
          );
  return indexes.map((index) => {
    assert.equal(parents[index].id, parent.id);
    return {
      ...anchor,
      chunkId: `${anchor.documentId}:v${ref.version}:c${index}:${ref.generation}`,
      chunkIndex: index,
      sourceReference: { ...ref, chunkIndex: index },
      content: doc.chunks[index].content,
      keywordScore: null,
      semanticScore: null,
      contextOrigin: {
        kind: 'parent-neighbor',
        anchorChunkId: anchor.chunkId,
        parentSectionId: parent.id,
      },
    };
  });
}
module.exports = { parentChunks };
