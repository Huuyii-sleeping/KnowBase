import { describe, it, expect, vi } from 'vitest';
vi.mock('../../documents/entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
import { RagIndexGateway } from './rag-index.gateway';
function fixture() {
  const snapshot = {
      documentId: 'doc',
      version: 1,
      contentId: 'body',
      generation: 'g',
    },
    route = { space_id: 'space', dimensions: 2, backend: 'milvus' };
  const hit = {
    ...snapshot,
    physicalId: 'chunk',
    content: 'original',
    chunkIndex: 0,
    score: 0.8,
  };
  const es = {
    searchChunks: vi.fn().mockResolvedValue([]),
    hydrateChunks: vi.fn(async (hits) => hits),
    discardGeneration: vi.fn(),
  };
  const routes = {
    current: vi.fn().mockResolvedValue(route),
    snapshots: vi.fn().mockResolvedValue([snapshot]),
  };
  const store = { search: vi.fn().mockResolvedValue([hit]) },
    proofs = { verifyAll: vi.fn() };
  const source = { manager: {}, query: vi.fn().mockResolvedValue([]) };
  const gateway = new RagIndexGateway(
    es as any,
    routes as any,
    proofs as any,
    { collection: async () => store } as any,
    { fingerprint: 'space', dimensions: 2 } as any,
    source as any,
    {} as any,
  );
  return { gateway, es, routes, store, proofs, source, snapshot, route };
}
describe('production semantic gateway', () => {
  it('returns same-generation ES source bodies and drops a late changed head', async () => {
    const f = fixture();
    expect(
      await f.gateway.searchChunks({ queryVector: [1, 0], topK: 3 }),
    ).toEqual([
      expect.objectContaining({
        id: 'chunk',
        generation: 'g',
        content: 'original',
      }),
    ]);
    f.routes.snapshots
      .mockResolvedValueOnce([f.snapshot])
      .mockResolvedValueOnce([]);
    expect(
      await f.gateway.searchChunks({ queryVector: [1, 0], topK: 3 }),
    ).toEqual([]);
  });
  it('never silently falls back on Milvus or proof failure', async () => {
    const f = fixture();
    f.store.search.mockRejectedValue(Error('offline'));
    await expect(
      f.gateway.searchChunks({ queryVector: [1, 0], topK: 3 }),
    ).rejects.toThrow('offline');
    expect(f.es.searchChunks).not.toHaveBeenCalled();
  });
  it('globally ranks multiple source batches rather than truncating the document scope', async () => {
    const f = fixture();
    f.routes.snapshots.mockResolvedValue(
      Array.from({ length: 1001 }, (_, i) => ({
        ...f.snapshot,
        documentId: String(i),
      })),
    );
    f.store.search
      .mockResolvedValueOnce([{ ...f.snapshot, physicalId: 'low', score: 0.4 }])
      .mockResolvedValueOnce([
        { ...f.snapshot, physicalId: 'high', score: 0.9 },
      ]);
    await f.gateway.searchChunks({ queryVector: [1, 0], topK: 1 });
    expect(f.store.search).toHaveBeenCalledTimes(2);
    expect(f.es.hydrateChunks.mock.calls[0][0][0].physicalId).toBe('high');
  });
  it('does not discard a generation still referenced by any head', async () => {
    const f = fixture();
    f.source.query.mockResolvedValue([{}]);
    await f.gateway.discardGeneration('rag', 'g');
    expect(f.es.discardGeneration).not.toHaveBeenCalled();
  });
});
