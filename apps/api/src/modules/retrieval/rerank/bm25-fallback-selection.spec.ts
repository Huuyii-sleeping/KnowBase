import { describe, expect, it } from 'vitest';
import { candidate } from './bge.fixture';
import { selectBm25Fallback } from './bm25-fallback-selection';
import { selectRrfFallback } from './rrf-fallback-selection';

const pool = () =>
  ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({
    ...candidate(id, 10 - i),
    title: '',
    content: i === 5 ? '校准材料' : 'other',
    rerankScore: 1,
  }));
describe('protected BM25 fallback', () => {
  it('preserves both rule anchors and fills all remaining slots by lexical evidence', () => {
    const items = pool(),
      before = structuredClone(items);
    const result = selectBm25Fallback('校准材料', items, items.slice(0, 2), {
      topK: 5,
    });
    expect(result.strategy).toBe('rule_anchors_bm25');
    expect(result.items.map((x) => x.chunkId)).toEqual([
      'a',
      'b',
      'f',
      'c',
      'd',
    ]);
    expect(result.items.map((x) => x.rerankScore)).toEqual([
      5 / 6,
      4 / 6,
      3 / 6,
      2 / 6,
      1 / 6,
    ]);
    expect(items).toEqual(before);
    expect(result.items[2].content).toBe('校准材料');
  });
  it('uses full RRF order for lexical ties and when no remaining candidate matches', () => {
    const items = pool();
    Object.assign(items[4], {
      sources: ['keyword', 'semantic'],
      semanticScore: 1,
    });
    items[5].content = 'other';
    for (const query of ['unmatched', 'other']) {
      const result = selectBm25Fallback(query, items, items.slice(0, 2), {
        topK: 5,
      });
      expect(result.items).toEqual(
        selectRrfFallback(items, items.slice(0, 2), { topK: 5 }).items,
      );
      expect(result.strategy).toBe(
        query === 'other' ? 'rule_anchors_bm25' : 'rule_anchors_rrf',
      );
    }
  });
  it('keeps exact rule output for duplicate or missing ids and unusable routes', () => {
    for (const items of [
      [...pool(), pool()[0]],
      [{ ...pool()[0], chunkId: undefined }],
      [{ ...pool()[0], sources: [], keywordScore: null }],
    ]) {
      const baseline = items.map((x) => ({ ...x, rerankScore: 1 }));
      const result = selectBm25Fallback('校准', items, baseline, { topK: 5 });
      expect(result.items).toBe(baseline);
      expect(result.strategy).toBeUndefined();
    }
    expect(selectBm25Fallback('校准', pool(), [], { topK: NaN })).toEqual({
      items: [],
    });
  });
  it('respects document caps, budgets, oversized first source and TopK zero', () => {
    const items = pool();
    for (const x of items.slice(0, 3)) x.documentId = 'shared';
    items[5].documentId = 'shared';
    const result = selectBm25Fallback('校准材料', items, items.slice(0, 2), {
      topK: 5,
    });
    expect(result.items.map((x) => x.chunkId)).toEqual([
      'a',
      'b',
      'f',
      'd',
      'e',
    ]);
    expect(
      selectBm25Fallback('校准材料', items, items.slice(0, 2), {
        topK: 5,
        maxChunksPerDocument: 2,
      }).items.map((x) => x.chunkId),
    ).toEqual(['a', 'b', 'd', 'e']);
    const budget = selectBm25Fallback('校准材料', items, items.slice(0, 2), {
      topK: 5,
      maxContextCharacters: 6,
    });
    expect(budget.items.map((x) => x.chunkId)).toEqual(['a']);
    const oversized = selectBm25Fallback('校准材料', items, items.slice(0, 2), {
      topK: 5,
      maxContextCharacters: 1,
    });
    expect(oversized.items.map((x) => x.chunkId)).toEqual(['a']);
    expect(
      selectBm25Fallback('校准材料', items, [], { topK: 0 }).items,
    ).toEqual([]);
  });
});
