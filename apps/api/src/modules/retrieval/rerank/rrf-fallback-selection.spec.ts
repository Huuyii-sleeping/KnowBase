import { describe, expect, it } from 'vitest';
import { candidate } from './bge.fixture';
import { RerankService } from './rerank.service';
import { selectRrfFallback } from './rrf-fallback-selection';

describe('protected RRF fallback selection', () => {
  it('keeps the first two rule members and fills from actual route ranks without mutating inputs', () => {
    const pool = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) =>
      candidate(id, 100 - i * 10),
    );
    Object.assign(pool[4], {
      sources: ['semantic'],
      keywordScore: 999,
      semanticScore: 0.9,
    });
    Object.assign(pool[5], {
      sources: ['semantic'],
      keywordScore: null,
      semanticScore: 1,
    });
    const before = structuredClone(pool);
    const baseline = pool
      .slice(0, 2)
      .map((item) => ({ ...item, rerankScore: 1 }));
    const result = selectRrfFallback(pool, baseline, { topK: 5 });
    expect(result.applied).toBe(true);
    expect(result.items.map((x) => x.chunkId)).toEqual([
      'a',
      'b',
      'f',
      'e',
      'c',
    ]);
    expect(result.items.map((x) => x.rerankScore)).toEqual([
      5 / 6,
      4 / 6,
      3 / 6,
      2 / 6,
      1 / 6,
    ]);
    expect(result.items[3]).toMatchObject({
      keywordScore: 999,
      sources: ['semantic'],
      content: '正文证据',
    });
    expect(pool).toEqual(before);
  });

  it('never invents a second-path contribution, keeps ties stable and ignores nonfinite scores', () => {
    const keywordOnly = candidate('keyword', 100);
    keywordOnly.semanticScore = 999;
    const dual = {
      ...candidate('dual', 1),
      sources: ['keyword', 'semantic'] as const,
      semanticScore: 1,
    };
    const pool = [
      keywordOnly,
      { ...dual, sources: [...dual.sources] },
      candidate('bad', NaN),
    ];
    expect(
      selectRrfFallback(pool, [], { topK: 3 }).items.map((x) => x.chunkId),
    ).toEqual(['dual', 'keyword', 'bad']);
    const tied = [
      candidate('first'),
      {
        ...candidate('second'),
        sources: ['semantic'] as Array<'semantic'>,
        keywordScore: null,
        semanticScore: 1,
      },
    ];
    expect(
      selectRrfFallback(tied, [], { topK: 2 }).items.map((x) => x.chunkId),
    ).toEqual(['first', 'second']);
  });

  it('retains exact rule results when identities or route scores cannot support RRF', () => {
    const rule = new RerankService();
    const pools = [
      [],
      [candidate('a'), candidate('a')],
      [{ ...candidate('a'), chunkId: undefined }],
      [{ ...candidate('a'), sources: [] }],
      [{ ...candidate('a'), keywordScore: null }],
      [candidate('a', Infinity)],
    ];
    for (const pool of pools) {
      const baseline = rule.rerank('证据', pool, { topK: 5 });
      const result = selectRrfFallback(pool, baseline, { topK: 5 });
      expect(result).toEqual({ applied: false, items: baseline });
      expect(result.items).toBe(baseline);
    }
    const baseline = [{ ...candidate('foreign'), rerankScore: 1 }];
    expect(
      selectRrfFallback([candidate('a')], baseline, { topK: 5 }).applied,
    ).toBe(false);
    expect(selectRrfFallback([candidate('a')], [], { topK: NaN }).applied).toBe(
      false,
    );
  });

  it('preserves default and explicit document limits, UTF16 budgets and the first oversized exception', () => {
    const pool = ['a', 'b', 'c', 'd'].map((id, i) => candidate(id, 4 - i));
    for (const item of pool.slice(0, 3)) {
      item.documentId = 'shared';
      item.content = '😀';
    }
    pool[3].content = '12';
    const rule = new RerankService();
    const defaults = { topK: 5 };
    expect(
      selectRrfFallback(
        pool,
        rule.rerank('证据', pool, defaults),
        defaults,
      ).items.map((x) => x.chunkId),
    ).toEqual(['a', 'b', 'c', 'd']);
    const options = {
      topK: 3,
      maxChunksPerDocument: 1,
      maxContextCharacters: 4,
    };
    expect(
      selectRrfFallback(
        pool,
        rule.rerank('证据', pool, options),
        options,
      ).items.map((x) => x.chunkId),
    ).toEqual(['a', 'd']);
    const oversized = { topK: 3, maxContextCharacters: 1 };
    const result = selectRrfFallback(
      pool,
      rule.rerank('证据', pool, oversized),
      oversized,
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0].content).toBe('😀');
    expect(selectRrfFallback(pool, [], { topK: 0 }).items).toEqual([]);
  });
});
