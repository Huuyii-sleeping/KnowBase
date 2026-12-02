import { describe, expect, it } from 'vitest';
import {
  assertChunk,
  assertVector,
  compatibleCosine,
  hashText,
  shadowKey,
} from './shadow-contract';
import { fixtureChunk } from './shadow.fixture';
describe('shadow identity and vector contract', () => {
  it('maps same, orthogonal and opposite cosine to ES scores', () => {
    expect([1, 0, -1].map(compatibleCosine)).toEqual([1, 0.5, 0]);
    expect(() => compatibleCosine(NaN)).toThrow();
    expect(() => compatibleCosine(2)).toThrow();
  });
  it('validates vectors and never mixes revisions or spaces', () => {
    const chunk = fixtureChunk();
    expect(() => assertChunk(chunk, 2, chunk.embeddingSpaceId)).not.toThrow();
    for (const v of [[0, 0], [1], [Infinity, 1], []])
      expect(() => assertVector(v, 2)).toThrow();
    expect(() =>
      assertChunk({ ...chunk, content: 'changed' }, 2, chunk.embeddingSpaceId),
    ).toThrow();
    expect(() =>
      assertChunk({ ...chunk, version: 2 }, 2, chunk.embeddingSpaceId),
    ).toThrow();
    expect(() => assertChunk(chunk, 2, hashText('different'))).toThrow();
    expect(shadowKey(chunk)).not.toBe(
      shadowKey({
        ...chunk,
        generation: '22222222-2222-4222-8222-222222222222',
      }),
    );
  });
});
