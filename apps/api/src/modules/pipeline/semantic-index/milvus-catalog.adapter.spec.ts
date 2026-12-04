import { describe, it, expect, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
const { client } = vi.hoisted(() => ({
  client: {
    connectPromise: Promise.resolve(),
    listAliases: vi.fn(),
    showCollections: vi.fn(),
    createAlias: vi.fn(),
    alterAlias: vi.fn(),
    closeConnection: vi.fn(),
  },
}));
vi.mock('@zilliz/milvus2-sdk-node', () => ({
  MilvusClient: class {
    constructor() {
      return client;
    }
  },
}));
vi.mock('../../retrieval/milvus/collection.store', () => ({
  MilvusCollectionStore: class {
    initialize = vi.fn();
  },
}));
import { MilvusCatalogAdapter } from './milvus-catalog.adapter';
const target = {
  name: 'kb_vector_' + 'a'.repeat(32),
  space_id: 'f'.repeat(64),
  dimensions: 2,
  state: 'building',
};
describe('Milvus collection catalog', () => {
  it('validates alias and caches schema-checked collection initialization', async () => {
    expect(
      () =>
        new MilvusCatalogAdapter(
          new ConfigService({ MILVUS_ALIAS: 'bad alias' }),
        ),
    ).toThrow();
    const adapter = new MilvusCatalogAdapter(new ConfigService());
    expect(await adapter.collection(target)).toBe(
      await adapter.collection(target),
    );
    await adapter.onModuleDestroy();
    expect(client.closeConnection).toHaveBeenCalled();
  });
  it.each([false, true])(
    'creates or moves alias without interpreting connection failures as missing: %s',
    async (exists) => {
      const adapter = new MilvusCatalogAdapter(new ConfigService());
      client.listAliases
        .mockReset()
        .mockResolvedValueOnce({ error_code: 'Success', aliases: [] })
        .mockResolvedValue({
          error_code: 'Success',
          aliases: exists ? ['kb_rag_vectors'] : [],
        });
      client.showCollections.mockResolvedValue({
        error_code: 'Success',
        data: [{ name: 'other' }],
      });
      client.createAlias
        .mockReset()
        .mockResolvedValue({ error_code: 'Success' });
      client.alterAlias
        .mockReset()
        .mockResolvedValue({ error_code: 'Success' });
      await adapter.pointAlias(target);
      expect(
        exists ? client.alterAlias : client.createAlias,
      ).toHaveBeenCalledWith({
        collection_name: target.name,
        alias: 'kb_rag_vectors',
      });
      client.listAliases.mockRejectedValueOnce(Error('auth failure'));
      await expect(adapter.pointAlias(target)).rejects.toThrow('auth failure');
    },
  );
});
