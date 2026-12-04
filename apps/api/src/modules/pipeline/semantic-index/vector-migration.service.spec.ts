import { describe, it, expect, vi } from 'vitest';
vi.mock('../../documents/entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
import { VectorMigrationService } from './vector-migration.service';
import { chunksDigest } from '../../retrieval/milvus/vector-contract';
function fixture() {
  const target = { name: 'target', state: 'building', space_id: 'space' },
    snapshot = { documentId: 'd', version: 1, contentId: 'c', generation: 'g' };
  const source = { query: vi.fn().mockResolvedValue([target]) },
    routes = { snapshots: vi.fn().mockResolvedValue([snapshot]) };
  const proofs = { record: vi.fn(), verifyAll: vi.fn() },
    es = { exportChunks: vi.fn().mockResolvedValue([]) };
  const store = {
    upsert: vi.fn(),
    read: vi.fn().mockResolvedValue([]),
    remove: vi.fn(),
  };
  const service = new VectorMigrationService(
    source as any,
    routes as any,
    proofs as any,
    es as any,
    { collection: async () => store } as any,
  );
  return { target, snapshot, source, routes, proofs, es, store, service };
}
describe('migration and restoration verifier', () => {
  it('preserves source identity and never changes the official head', async () => {
    const f = fixture();
    expect(await f.service.backfill('d', 'target')).toBe(true);
    expect(f.proofs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        ...f.snapshot,
        collection: 'target',
        count: 0,
        digest: chunksDigest([]),
      }),
    );
    expect(
      f.source.query.mock.calls.every(
        ([sql]) => !sql.includes('UPDATE kh_index_head'),
      ),
    ).toBe(true);
  });
  it('removes a backfill whose current source changed', async () => {
    const f = fixture();
    f.routes.snapshots
      .mockResolvedValueOnce([f.snapshot])
      .mockResolvedValueOnce([]);
    expect(await f.service.backfill('d', 'target')).toBe(false);
    expect(f.store.remove).toHaveBeenCalledWith(f.snapshot);
    expect(f.proofs.record).not.toHaveBeenCalled();
  });
  it.each(['unknown', 'retired', 'readback'])(
    'rejects %s destination or content',
    async (mode) => {
      const f = fixture();
      if (mode === 'unknown') f.source.query.mockResolvedValue([]);
      if (mode === 'retired') f.target.state = 'retired';
      if (mode === 'readback') f.store.read.mockResolvedValue([{}]);
      await expect(f.service.backfill('d', 'target')).rejects.toThrow();
      expect(f.proofs.record).not.toHaveBeenCalled();
    },
  );
  it('requires a saved current digest before ES rollback, and does not need Milvus', async () => {
    const f = fixture();
    f.source.query.mockResolvedValue([{ digest: 'outdated', chunk_count: 0 }]);
    await expect(
      f.service.verify(f.target as any, [f.snapshot], false),
    ).rejects.toThrow('RESTORE_REQUIRED');
    f.source.query.mockResolvedValue([
      { digest: chunksDigest([]), chunk_count: 0 },
    ]);
    await f.service.verify(f.target as any, [f.snapshot], false);
    expect(f.store.read).not.toHaveBeenCalled();
  });
});
