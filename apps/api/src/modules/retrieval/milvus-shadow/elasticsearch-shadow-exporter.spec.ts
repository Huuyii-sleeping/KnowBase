import { describe, it, expect, vi } from 'vitest';
import { ElasticsearchShadowExporter } from './elasticsearch-shadow-exporter';
import { fixtureChunk } from './shadow.fixture';
const chunk = fixtureChunk();
function fixture() {
  const row = {
    document_id: chunk.documentId,
    document_version: 1,
    generation_id: chunk.generation,
    chunk_index: 0,
    content: chunk.content,
    embedding: chunk.embedding,
    ingestion: {
      contentHash: chunk.contentHash,
      embeddingFingerprint: chunk.embeddingSpaceId,
    },
  };
  const hit = { _id: chunk.physicalId, _source: row, sort: [1] };
  const client = {
    openPointInTime: vi.fn().mockResolvedValue({ id: 'pit' }),
    closePointInTime: vi.fn(),
    search: vi
      .fn()
      .mockResolvedValueOnce({
        pit_id: 'new-pit',
        hits: { total: { value: 1, relation: 'eq' }, hits: [hit] },
      })
      .mockResolvedValue({
        hits: { total: { value: 1, relation: 'eq' }, hits: [] },
      }),
    mget: vi.fn().mockResolvedValue({ docs: [{ ...hit, found: true }] }),
  };
  return {
    row,
    hit,
    client,
    exporter: new ElasticsearchShadowExporter(
      client as any,
      'chunks',
      2,
      chunk.embeddingSpaceId,
    ),
  };
}
describe('read-only ES shadow export', () => {
  it('exports exact generation with PIT and closes updated PIT', async () => {
    const f = fixture();
    expect(await f.exporter.capture(chunk)).toEqual([chunk]);
    expect(f.client.closePointInTime).toHaveBeenCalledWith({ id: 'new-pit' });
    expect(f.client.search.mock.calls[1][0].search_after).toEqual([1]);
  });
  it.each([
    'hash',
    'space',
    'identity',
    'duplicate',
    'partial',
    'cursor',
    'transport',
    'empty',
    'budget',
  ])('rejects %s and closes PIT', async (mode) => {
    const f = fixture();
    if (mode === 'hash') f.row.ingestion.contentHash = 'bad';
    if (mode === 'space') delete (f.row.ingestion as any).embeddingFingerprint;
    if (mode === 'identity') f.row.document_version = 2;
    if (mode === 'duplicate')
      f.client.search
        .mockReset()
        .mockResolvedValueOnce({ hits: { total: 2, hits: [f.hit, f.hit] } });
    if (mode === 'partial')
      f.client.search
        .mockReset()
        .mockResolvedValue({ hits: { total: 2, hits: [] } });
    if (mode === 'cursor') delete (f.hit as any).sort;
    if (mode === 'transport')
      f.client.search.mockReset().mockRejectedValue(new Error('offline'));
    if (mode === 'empty')
      f.client.search
        .mockReset()
        .mockResolvedValue({ hits: { total: 0, hits: [] } });
    if (mode === 'budget')
      f.client.search
        .mockReset()
        .mockResolvedValue({ hits: { total: 5001, hits: [] } });
    await expect(f.exporter.capture(chunk)).rejects.toThrow();
    expect(f.client.closePointInTime).toHaveBeenCalledOnce();
  });
  it('hydrates source by exact physical ID and rejects a newer or missing source', async () => {
    const f = fixture();
    const hit = { ...chunk, rawScore: 1, score: 1 };
    expect((await f.exporter.hydrate([hit]))[0].content).toBe(chunk.content);
    f.row.document_version = 2;
    await expect(f.exporter.hydrate([hit])).rejects.toThrow('identity');
    f.client.mget.mockResolvedValue({ docs: [{ found: false }] } as any);
    await expect(f.exporter.hydrate([hit])).rejects.toThrow('readable');
  });
});
