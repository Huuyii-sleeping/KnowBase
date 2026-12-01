import { describe, expect, it, vi } from 'vitest';
import { KnowledgeGraphQueryService } from './knowledge-graph-query.service';

describe('KnowledgeGraphQueryService', () => {
  it('passes only the current user visible documents to Neo4j', async () => {
    const graphResult = [
      {
        seed: { key: '产品:knowbase', name: 'KnowBase', type: '产品' },
        entities: [],
        relations: [],
      },
    ];
    const graphIndex = {
      searchRelated: vi.fn().mockResolvedValue(graphResult),
    };
    const service = new KnowledgeGraphQueryService(
      {
        findVisiblePublishedScope: vi
          .fn()
          .mockResolvedValue([{ documentId: 'document-1', version: 2 }]),
      } as any,
      graphIndex as any,
    );

    await expect(
      service.search({ query: ' KnowBase ', maxHops: 2, limit: 20 }, {
        id: 'user-1',
      } as any),
    ).resolves.toEqual({
      query: 'KnowBase',
      maxHops: 2,
      items: graphResult,
    });
    expect(graphIndex.searchRelated).toHaveBeenCalledWith({
      query: 'KnowBase',
      allowedDocumentIds: ['document-1'],
      allowedDocumentScope: [{ documentId: 'document-1', version: 2 }],
      maxHops: 2,
      limit: 20,
    });
  });
  it('does not query the graph when authorization fails', async () => {
    const graph = { searchRelated: vi.fn() };
    const service = new KnowledgeGraphQueryService(
      {
        findVisiblePublishedScope: vi
          .fn()
          .mockRejectedValue(new Error('database failed')),
      } as any,
      graph as any,
    );
    await expect(
      service.search({ query: 'test', maxHops: 1, limit: 10 }, {
        id: 'reader',
      } as any),
    ).rejects.toThrow('database failed');
    expect(graph.searchRelated).not.toHaveBeenCalled();
  });
});
