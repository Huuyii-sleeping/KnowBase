import { describe, expect, it, vi } from 'vitest';
import { SearchQueryService } from './search-query.service';

describe('SearchQueryService', () => {
  it('passes the authorized revision scope with IDs and never falls back to unrestricted search on errors', async () => {
    const scope = [{ documentId: 'doc', version: 2 }];
    const documents = {
      findVisiblePublishedScope: vi.fn().mockResolvedValue(scope),
    };
    const index = {
      searchDocuments: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    };
    const service = new SearchQueryService(index as any, documents as any);
    const query = { page: 1, pageSize: 10 };
    const user = { id: 'reader' } as any;
    await service.searchDocuments(query, user);
    expect(index.searchDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({
        allowedDocumentIds: ['doc'],
        allowedDocumentScope: scope,
      }),
    );
    documents.findVisiblePublishedScope.mockResolvedValueOnce([]);
    await service.searchDocuments(query, user);
    expect(index.searchDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({
        allowedDocumentIds: [],
        allowedDocumentScope: [],
      }),
    );
    documents.findVisiblePublishedScope.mockRejectedValueOnce(
      new Error('authorization unavailable'),
    );
    await expect(service.searchDocuments(query, user)).rejects.toThrow(
      'authorization unavailable',
    );
    expect(index.searchDocuments).toHaveBeenCalledTimes(2);
  });
  it('normalizes search inputs before querying the index', async () => {
    const searchDocuments = vi.fn().mockResolvedValue({
      items: [],
      page: 2,
      pageSize: 10,
      total: 0,
    });
    const service = new SearchQueryService(
      { searchDocuments } as any,
      undefined,
    );

    await service.searchDocuments({
      keyword: '  RabbitMQ  ',
      category: '  platform ',
      team: ' ',
      tag: undefined,
      page: 2,
      pageSize: 10,
    });

    expect(searchDocuments).toHaveBeenCalledWith({
      keyword: 'RabbitMQ',
      category: 'platform',
      team: undefined,
      tag: undefined,
      page: 2,
      pageSize: 10,
    });
  });
});
