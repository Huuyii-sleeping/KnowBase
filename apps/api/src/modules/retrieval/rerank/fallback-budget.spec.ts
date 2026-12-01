import { describe, expect, it } from 'vitest';
import { candidate } from './bge.fixture';
import { selectFallbackBudget } from './fallback-budget';

describe('local fallback admission budget', () => {
  it('admits a table and its separate conditions while retaining room for other documents', () => {
    const pool = [
      { ...candidate('table'), documentId: 'manual', content: '数量表' },
      { ...candidate('version'), documentId: 'manual', content: '现行版本' },
      {
        ...candidate('conditions'),
        documentId: 'manual',
        content: '按完整套计算',
      },
      { ...candidate('extra'), documentId: 'manual', content: '无关说明' },
      candidate('supplement'),
      candidate('comparison'),
    ];
    const before = structuredClone(pool);
    expect(
      selectFallbackBudget(pool, { topK: 5 }).map((x) => x.chunkId),
    ).toEqual(['table', 'version', 'conditions', 'supplement', 'comparison']);
    expect(
      selectFallbackBudget(pool, {
        topK: 5,
        maxChunksPerDocument: 2,
      }).map((x) => x.chunkId),
    ).toEqual(['table', 'version', 'supplement', 'comparison']);
    expect(pool).toEqual(before);
  });

  it('counts UTF16 characters, skips oversized later items and preserves source identity', () => {
    const pool = [
      { ...candidate('a'), content: '😀' },
      { ...candidate('b'), content: 'long' },
      { ...candidate('c'), content: 'ab' },
    ];
    expect(
      selectFallbackBudget(pool, { topK: 5, maxContextCharacters: 4 }).map(
        (x) => x.chunkId,
      ),
    ).toEqual(['a', 'c']);
    expect(
      selectFallbackBudget(pool, { topK: 5, maxContextCharacters: 1 })[0],
    ).toMatchObject({ ...pool[0], rerankScore: 0.5 });
  });
  it('uses explicit caps and permits empty bodies without changing source content', () => {
    const pool = ['a', 'b', 'c'].map((id) => ({
      ...candidate(id),
      documentId: 'shared',
      content: undefined,
    }));
    const result = selectFallbackBudget(pool, {
      topK: 3,
      maxChunksPerDocument: 1,
    });
    expect(result).toHaveLength(1);
    expect(result[0].content).toBeUndefined();
    expect(selectFallbackBudget(pool, { topK: 0 })).toEqual([]);
  });
});
