import { describe, expect, it } from 'vitest';
import { Document } from '@langchain/core/documents';
import {
  toSearchDocument,
  fromSearchDocument,
} from './search-document';

import { searchItemFixture as fixture } from './search-item.fixture';

describe('versioned search Document mapping', () => {
  it('preserves all identities, scores, graph dependencies, optional positions and body through serialization', () => {
    const item = {
      ...fixture(),
      rerankModelScore: -1.25,
      sourceRange: { start: 8, end: 34, source: { page: 2 } },
      contentRange: { start: 0, end: 34 },
    };
    const before = structuredClone(item),
      doc = toSearchDocument(item);
    expect(doc).toBeInstanceOf(Document);
    expect(doc.pageContent).toBe(item.content);
    expect(fromSearchDocument(doc)).toEqual(item);
    expect(
      fromSearchDocument(
        new Document(
          JSON.parse(
            JSON.stringify({
              id: doc.id,
              pageContent: doc.pageContent,
              metadata: doc.metadata,
            }),
          ),
        ),
      ),
    ).toEqual(item);
    doc.metadata.item.tags.push('changed');
    expect(item).toEqual(before);
  });
  it('preserves metadata-only, explicit undefined and empty bodies without inventing evidence', () => {
    for (const body of [{}, { content: undefined }, { content: '' }]) {
      const { content: _, ...base } = fixture();
      const item = { ...base, ...body };
      const result = fromSearchDocument(toSearchDocument(item));
      expect(result).toEqual(item);
      expect(Object.hasOwn(result, 'content')).toBe(
        Object.hasOwn(item, 'content'),
      );
    }
    const graph = {
      ...fixture(),
      sources: ['graph'] as const,
      chunkId: undefined,
      sourceReference: undefined,
    };
    expect(
      fromSearchDocument(
        toSearchDocument({ ...graph, sources: [...graph.sources] }),
      ),
    ).toEqual(graph);
  });
  it('does not return references into the Document metadata', () => {
    const doc = toSearchDocument(fixture());
    const result = fromSearchDocument(doc);
    result.sourceReference!.generation = 'mutated';
    result.tags.push('changed');
    expect(doc.metadata.item.sourceReference.generation).toBe(
      'generation-3',
    );
    expect(doc.metadata.item.tags).toEqual(['tag']);
  });
  it.each([
    { documentId: '' },
    { documentVersion: 0 },
    { sources: ['foreign'] },
    { score: NaN },
    { semanticScore: Infinity },
    { content: 42 },
    {
      sourceReference: {
        version: 3,
        contentId: '',
        generation: 'g',
        chunkIndex: 2,
      },
    },
  ])(
    'rejects malformed source metadata before building a Document: %j',
    (change) => {
      expect(() =>
        toSearchDocument({ ...fixture(), ...change } as any),
      ).toThrow();
    },
  );
  it('rejects foreign envelopes, changed identities and inconsistent source versions rather than returning partial fields', () => {
    expect(() =>
      fromSearchDocument(
        new Document({
          pageContent: 'text',
          metadata: { documentId: 'doc' },
        }),
      ),
    ).toThrow();
    for (const mutate of [
      (d: Document) => {
        d.id = 'foreign';
      },
      (d: Document) => {
        d.metadata.item.documentVersion = 8;
      },
      (d: Document) => {
        d.metadata.item.chunkIndex = 9;
      },
      (d: Document) => {
        d.metadata.schema = 'unknown';
      },
      (d: Document) => {
        d.metadata.item.content = 'forged';
      },
    ]) {
      const doc = toSearchDocument(fixture());
      mutate(doc);
      expect(() => fromSearchDocument(doc)).toThrow();
    }
    const { content, ...empty } = fixture();
    const doc = toSearchDocument(empty);
    doc.pageContent = 'invented';
    expect(() => fromSearchDocument(doc)).toThrow();
  });
});
