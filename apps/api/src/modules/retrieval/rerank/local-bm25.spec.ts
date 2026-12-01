import { describe, expect, it } from 'vitest';
import { candidate } from './bge.fixture';
import { localBm25Tokens, scoreLocalBm25 } from './local-bm25';

describe('pool-local BM25', () => {
  it('normalizes full-width Latin, digits and Chinese bigrams without crossing boundaries', () => {
    expect(localBm25Tokens('ＡＰＩ 123 轮组校准，正文')).toEqual([
      'api',
      '123',
      '轮组',
      '组校',
      '校准',
      '正文',
    ]);
    expect(localBm25Tokens('的 😀')).toEqual([]);
  });
  it('scores title and full body and deduplicates query terms', () => {
    const pool = [
      { ...candidate('a'), title: '校准', content: '' },
      { ...candidate('b'), title: '', content: '校准材料' },
      { ...candidate('c'), title: '', content: 'other' },
    ];
    const scores = scoreLocalBm25('校准', pool);
    expect(scores.get('a')).toBeGreaterThan(0);
    expect(scores.get('b')).toBeGreaterThan(0);
    expect(scores.get('c')).toBe(0);
    expect(scoreLocalBm25('校准 校准', pool)).toEqual(scores);
  });
  it('handles empty documents, absent terms and empty pools with finite scores', () => {
    const pool = [{ ...candidate('a'), title: '', content: undefined }];
    expect(scoreLocalBm25('不存在', pool).get('a')).toBe(0);
    expect(scoreLocalBm25('', pool).get('a')).toBe(0);
    expect(scoreLocalBm25('校准', [])).toEqual(new Map());
  });
  it('uses standard k1=1.2,b=.75 saturation and pool-local IDF', () => {
    const pool = [
      { ...candidate('a'), title: '', content: 'api api' },
      { ...candidate('b'), title: '', content: 'other' },
    ];
    const expected =
      (Math.log(1 + 1.5 / 1.5) * 4.4) / (2 + 1.2 * (0.25 + (0.75 * 2) / 1.5));
    expect(scoreLocalBm25('api', pool).get('a')).toBeCloseTo(expected, 14);
  });
});
