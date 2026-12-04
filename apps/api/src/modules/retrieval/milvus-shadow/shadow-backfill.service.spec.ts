import { describe, expect, it, vi } from 'vitest';
import { ShadowBackfillService } from './shadow-backfill.service';
import { ShadowQueryService } from './shadow-query.service';
import { collectionForRun } from './shadow-contract';
import { fixtureChunk } from './shadow.fixture';
function fixture() {
  const chunk = fixtureChunk();
  const sources = { current: vi.fn().mockResolvedValue([chunk]) };
  const exporter = {
    hydrate: vi.fn(async (hits) => hits),
    capture: vi.fn().mockResolvedValue([chunk]),
  };
  const target = {
    collection: collectionForRun('11111111-1111-4111-8111-111111111111'),
    spaceId: chunk.embeddingSpaceId,
    removeDocument: vi.fn(),
    upsert: vi.fn(),
    read: vi.fn().mockResolvedValue([chunk]),
    remove: vi.fn(),
    search: vi.fn().mockResolvedValue([chunk]),
  };
  const manifests = {
    exclusive: (_run: string, _doc: string, work: () => Promise<any>) => work(),
    put: vi.fn(),
    ready: vi.fn().mockResolvedValue([chunk]),
  };
  return {
    chunk,
    sources,
    exporter,
    target,
    manifests,
    service: new ShadowBackfillService(
      sources as any,
      exporter as any,
      target as any,
      manifests as any,
    ),
  };
}
const user = { id: 'reader' } as any;
describe('shadow backfill workflow', () => {
  it('readback gates ready and repeat backfill remains deterministic', async () => {
    const f = fixture();
    expect(
      await f.service.backfill(
        '11111111-1111-4111-8111-111111111111',
        user,
        f.chunk,
      ),
    ).toBe('ready');
    expect(
      await f.service.backfill(
        '11111111-1111-4111-8111-111111111111',
        user,
        f.chunk,
      ),
    ).toBe('ready');
    expect(f.manifests.put.mock.calls.map((args) => args[4])).toEqual([
      'writing',
      'ready',
      'writing',
      'ready',
    ]);
  });
  it('does not export a stale snapshot', async () => {
    const f = fixture();
    f.sources.current.mockResolvedValue([]);
    expect(
      await f.service.backfill(
        '11111111-1111-4111-8111-111111111111',
        user,
        f.chunk,
      ),
    ).toBe('stale');
    expect(f.exporter.capture).not.toHaveBeenCalled();
    expect(f.target.remove).toHaveBeenCalled();
  });
  it.each(['upsert', 'read', 'manifest', 'cleanup'])(
    'fails closed and cleans up on %s failure',
    async (mode) => {
      const f = fixture();
      if (mode === 'upsert')
        f.target.upsert.mockRejectedValue(new Error('write'));
      if (mode === 'read') f.target.read.mockResolvedValue([]);
      if (mode === 'manifest')
        f.manifests.put.mockImplementation(async (...args) => {
          if (args[4] === 'ready') throw new Error('persist');
        });
      if (mode === 'cleanup') {
        f.target.upsert.mockRejectedValue(new Error('write'));
        f.target.remove.mockRejectedValue(new Error('cleanup'));
      }
      await expect(
        f.service.backfill(
          '11111111-1111-4111-8111-111111111111',
          user,
          f.chunk,
        ),
      ).rejects.toThrow();
      expect(f.manifests.put.mock.calls.at(-1)![4]).toBe(
        mode === 'cleanup' ? 'cleanup_failed' : 'failed',
      );
      expect(f.target.remove).toHaveBeenCalled();
    },
  );
  it('rechecks after write and drops a newly revoked snapshot', async () => {
    const f = fixture();
    f.sources.current
      .mockResolvedValueOnce([f.chunk])
      .mockResolvedValueOnce([f.chunk])
      .mockResolvedValueOnce([]);
    expect(
      await f.service.backfill(
        '11111111-1111-4111-8111-111111111111',
        user,
        f.chunk,
      ),
    ).toBe('stale');
    expect(f.target.remove).toHaveBeenCalled();
  });
  it('query filters non-first or late changed dependencies and empty scope returns nothing', async () => {
    const f = fixture();
    f.sources.current
      .mockResolvedValueOnce([f.chunk])
      .mockResolvedValueOnce([]);
    const query = new ShadowQueryService(
      f.sources as any,
      f.target as any,
      f.manifests as any,
      f.exporter as any,
    );
    expect(
      await query.search(
        '11111111-1111-4111-8111-111111111111',
        user,
        [1, 0],
        5,
      ),
    ).toEqual([]);
  });
});
