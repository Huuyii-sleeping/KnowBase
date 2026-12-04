import { describe, it, expect, vi } from 'vitest';
import { DataType } from '@zilliz/milvus2-sdk-node';
import { MilvusShadowStore } from './milvus-shadow.store';
import { shadowSchema } from './milvus-shadow.schema';
import { collectionForRun, shadowKey } from './shadow-contract';
import { fixtureChunk } from './shadow.fixture';
const c = fixtureChunk(),
  collection = collectionForRun(c.documentId);
function fixture() {
  const schema = shadowSchema(collection, 2, c.embeddingSpaceId);
  const actual = {
    ...schema,
    fields: schema.fields.map((f: any) => ({
      ...f,
      data_type: DataType[f.data_type],
      type_params: Object.entries({
        ...(f.dim ? { dim: f.dim } : {}),
        ...(f.max_length ? { max_length: f.max_length } : {}),
      }).map(([key, value]) => ({ key, value: String(value) })),
    })),
  };
  const ok = { error_code: 'Success', code: 0 };
  const row = {
    id: shadowKey(c),
    document_id: c.documentId,
    version: c.version,
    content_id: c.contentId,
    generation: c.generation,
    physical_id: c.physicalId,
    logical_id: c.logicalChunkId,
    chunk_index: c.chunkIndex,
    content: c.content,
    content_hash: c.contentHash,
    space_id: c.embeddingSpaceId,
    embedding: c.embedding,
    score: 0.8,
  };
  const client = {
    hasCollection: vi.fn().mockResolvedValue({ status: ok, value: false }),
    createCollection: vi.fn().mockResolvedValue(ok),
    createIndex: vi.fn().mockResolvedValue(ok),
    describeCollection: vi
      .fn()
      .mockResolvedValue({ status: ok, schema: actual }),
    describeIndex: vi.fn().mockResolvedValue({
      status: ok,
      index_descriptions: [
        {
          field_name: 'embedding',
          params: [
            { key: 'index_type', value: 'FLAT' },
            { key: 'metric_type', value: 'COSINE' },
          ],
        },
      ],
    }),
    loadCollectionAsync: vi.fn().mockResolvedValue(ok),
    getLoadingProgress: vi
      .fn()
      .mockResolvedValue({ status: ok, progress: '100' }),
    upsert: vi
      .fn()
      .mockResolvedValue({ status: ok, upsert_cnt: '1', err_index: [] }),
    query: vi.fn().mockResolvedValue({ status: ok, data: [row] }),
    search: vi.fn().mockResolvedValue({ status: ok, results: [row] }),
    delete: vi.fn().mockResolvedValue(ok),
    closeConnection: vi.fn(),
    dropCollection: vi.fn().mockResolvedValue(ok),
  };
  return {
    client,
    row,
    actual,
    store: new MilvusShadowStore(
      client as any,
      collection,
      2,
      c.embeddingSpaceId,
    ),
  };
}
describe('Milvus adapter', () => {
  it('checks schema/index and normalizes search score', async () => {
    const f = fixture();
    await f.store.initialize();
    await f.store.upsert([c]);
    expect(await f.store.read(c)).toEqual([c]);
    expect((await f.store.search([1, 0], 5, [c]))[0].score).toBe(0.9);
    expect(f.client.query.mock.calls[0][0].consistency_level).toBe(0);
    expect(await f.store.search([1, 0], 5, [])).toEqual([]);
    f.client.query.mockResolvedValue({
      status: { error_code: 'Success' },
      data: [],
    });
    await f.store.remove(c);
    await f.store.removeDocument(c.documentId);
    await f.store.drop();
    await f.store.close();
    await expect(f.store.read(c)).rejects.toThrow('not initialized');
  });
  it.each([
    'dimension',
    'field',
    'dynamic',
    'metric',
    'status',
    'missing-status',
    'deadline',
  ])('fails closed on %s', async (mode) => {
    const f = fixture();
    if (mode === 'dimension')
      f.actual.fields.at(-1)!.type_params = [{ key: 'dim', value: '3' }];
    if (mode === 'field') f.actual.fields[0].is_primary_key = false;
    if (mode === 'dynamic') f.actual.enable_dynamic_field = true;
    if (mode === 'metric')
      f.client.describeIndex.mockResolvedValue({
        status: { error_code: 'Success' },
        index_descriptions: [],
      });
    if (mode === 'status')
      f.client.createCollection.mockResolvedValue({
        error_code: 'UnexpectedError',
        code: 1,
      });
    if (mode === 'missing-status')
      f.client.hasCollection.mockResolvedValue({ value: false });
    if (mode === 'deadline')
      f.client.hasCollection.mockRejectedValue(new Error('deadline'));
    await expect(f.store.initialize()).rejects.toThrow();
    await expect(f.store.upsert([c])).rejects.toThrow('not initialized');
  });
  it('bounds collection load and rejects malformed progress', async () => {
    const f = fixture();
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(31000);
    try {
      await expect(f.store.initialize()).rejects.toThrow('deadline');
    } finally {
      now.mockRestore();
    }
    f.client.getLoadingProgress.mockResolvedValue({
      status: { error_code: 'Success' },
      progress: 'bad',
    });
    await expect(f.store.initialize()).rejects.toThrow('progress');
  });
  it('accepts exactly 5000 rows and rejects a larger document', async () => {
    const f = fixture();
    await f.store.initialize();
    const rows = Array.from({ length: 5001 }, (_, index) => {
      const chunk = {
        ...c,
        chunkIndex: index,
        logicalChunkId: `${c.documentId}:v1:c${index}`,
        physicalId: `${c.documentId}:v1:c${index}:${c.generation}`,
      };
      return {
        ...f.row,
        id: shadowKey(chunk),
        chunk_index: index,
        logical_id: chunk.logicalChunkId,
        physical_id: chunk.physicalId,
      };
    });
    let count = 5000;
    f.client.query.mockImplementation(async (request) => ({
      status: { error_code: 'Success' },
      data: rows.slice(
        request.offset,
        Math.min(count, request.offset + request.limit),
      ),
    }));
    expect((await f.store.read(c)).length).toBe(5000);
    count = 5001;
    await expect(f.store.read(c)).rejects.toThrow('budget');
  });
  it('never silently recreates a missing production collection during a query restart', async () => {
    const f = fixture();
    await expect(f.store.initialize(false)).rejects.toThrow('RESTORE_REQUIRED');
    expect(f.client.createCollection).not.toHaveBeenCalled();
  });
  it('resumes existing collection after interrupted index creation', async () => {
    const f = fixture();
    f.client.hasCollection.mockResolvedValue({
      status: { error_code: 'Success' },
      value: true,
    });
    await f.store.initialize();
    expect(f.client.createCollection).not.toHaveBeenCalled();
    expect(f.client.createIndex).toHaveBeenCalled();
  });
  it.each([
    'partial',
    'duplicate',
    'bad-vector',
    'bad-hit',
    'duplicate-hit',
    'out-of-scope',
    'read-scope',
    'cleanup',
  ])('rejects %s', async (mode) => {
    const f = fixture();
    await f.store.initialize();
    if (mode === 'partial') {
      f.client.upsert.mockResolvedValue({
        status: { error_code: 'Success' },
        upsert_cnt: '0',
        err_index: [0],
      });
      await expect(f.store.upsert([c])).rejects.toThrow('Partial');
    }
    if (mode === 'duplicate')
      await expect(f.store.upsert([c, c])).rejects.toThrow('Duplicate');
    if (mode === 'bad-vector')
      await expect(f.store.search([0, 0], 5, [c])).rejects.toThrow('vector');
    if (mode === 'bad-hit') {
      f.row.id = 'bad';
      await expect(f.store.search([1, 0], 5, [c])).rejects.toThrow('key');
    }
    if (mode === 'duplicate-hit') {
      f.client.search.mockResolvedValue({
        status: { error_code: 'Success' },
        results: [f.row, f.row],
      });
      await expect(f.store.search([1, 0], 5, [c])).rejects.toThrow(
        'result set',
      );
    }
    if (mode === 'out-of-scope' || mode === 'read-scope') {
      const other = { ...c, contentId: '22222222-2222-4222-8222-222222222222' };
      f.row.content_id = other.contentId;
      f.row.id = shadowKey(other);
      await expect(
        mode === 'read-scope'
          ? f.store.read(c)
          : f.store.search([1, 0], 5, [c]),
      ).rejects.toThrow('scope');
    }
    if (mode === 'cleanup')
      await expect(f.store.removeDocument(c.documentId)).rejects.toThrow(
        'cleanup',
      );
  });
});
