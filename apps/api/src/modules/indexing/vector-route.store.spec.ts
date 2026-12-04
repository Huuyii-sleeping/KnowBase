import { describe, it, expect, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { VectorRouteStore } from './vector-route.store';
import { VectorGenerationProofStore } from './vector-generation-proof.store';
describe('central vector route and activation proof', () => {
  it('missing managed route fails closed without silent ES fallback', async () => {
    const manager = { query: vi.fn().mockResolvedValue([]) },
      source = { manager };
    const routes = new VectorRouteStore(
      source as any,
      new ConfigService({ RAG_VECTOR_BACKEND: 'milvus' }),
    );
    await expect(routes.current()).rejects.toThrow('MIGRATION_REQUIRED');
  });
  it('rejects invalid mode and explicitly supports old ES deployment', async () => {
    expect(
      () =>
        new VectorRouteStore(
          {} as any,
          new ConfigService({ RAG_VECTOR_BACKEND: 'wrong' }),
        ),
    ).toThrow();
    const routes = new VectorRouteStore(
      {} as any,
      new ConfigService({ RAG_VECTOR_BACKEND: 'elasticsearch' }),
    );
    expect(await routes.current()).toBeNull();
    expect(await routes.targets()).toEqual([]);
  });
  it('compares complete snapshot identity and refuses any missing generation', async () => {
    const manager = { query: vi.fn().mockResolvedValue([{ n: 0 }]) };
    const proofs = new VectorGenerationProofStore({} as any, {} as any);
    const snapshots = [
      { documentId: 'doc', version: 2, contentId: 'body', generation: 'gen' },
    ];
    await expect(
      proofs.verifyAll(manager as any, snapshots, {
        name: 'collection',
        space_id: 'space',
      } as any),
    ).rejects.toThrow('BARRIER');
    expect(manager.query.mock.calls[0][1]).toEqual([
      JSON.stringify(snapshots),
      'collection',
      'space',
    ]);
    manager.query.mockResolvedValue([{ n: 1 }]);
    await expect(
      proofs.verifyAll(manager as any, snapshots, {
        name: 'collection',
        space_id: 'space',
      } as any),
    ).resolves.toBeUndefined();
  });
  it('takes a route share lock during activation and includes the building collection', async () => {
    const manager = { query: vi.fn().mockResolvedValue([{ n: 1 }]) },
      routes = {
        current: vi.fn().mockResolvedValue({ name: 'active' }),
        targets: vi.fn().mockResolvedValue([
          { name: 'active', space_id: 's' },
          { name: 'building', space_id: 's' },
        ]),
      };
    const proof = new VectorGenerationProofStore({} as any, routes as any);
    await proof.activation(manager as any, {
      documentId: 'doc',
      version: 1,
      contentId: 'c',
      generation: 'g',
    });
    expect(routes.current).toHaveBeenCalledWith(manager, true);
    expect(manager.query).toHaveBeenCalledTimes(2);
  });
  it('rejects a conflicting retry identity before persistence can overwrite completion', async () => {
    const source = { query: vi.fn().mockResolvedValue([]) };
    const proofs = new VectorGenerationProofStore(source as any, {} as any);
    await expect(
      proofs.record({
        documentId: 'doc',
        version: 1,
        contentId: 'c',
        generation: 'g',
        collection: 'col',
        spaceId: 's',
        count: 1,
        digest: 'd',
      }),
    ).rejects.toThrow('IMMUTABLE');
    source.query.mockResolvedValue([{}]);
    await expect(
      proofs.assertIdentity(
        { documentId: 'doc', version: 1, contentId: 'c', generation: 'g' },
        'changed',
      ),
    ).rejects.toThrow('IMMUTABLE');
  });
});
