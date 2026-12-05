import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { ElasticsearchParentReader } from './elasticsearch-parent.reader';
const parent = {
  schema: 'parent-section-v1',
  id: 'a'.repeat(64),
  headingPath: ['A'],
  firstChunk: 0,
  lastChunk: 3,
  start: 0,
  end: 100,
};
const hit = (i: number) => ({
  _id: `doc:v2:c${i}:gen`,
  _source: {
    document_id: 'doc',
    document_version: 2,
    generation_id: 'gen',
    chunk_index: i,
    content: `正文${i}`,
    ingestion: {
      parentSection: parent,
      contentHash: createHash('sha256')
        .update(`正文${i}`)
        .digest('hex'),
    },
  },
});
function fixture() {
  const search = vi.fn(async ({ query }) => ({
    hits: {
      hits: query.ids.values.map((id: string) =>
        hit(Number(id.split(':')[2].slice(1))),
      ),
    },
  }));
  return {
    search,
    reader: new ElasticsearchParentReader({ search } as any, 'chunks'),
  };
}
describe('exact parent chunk reader', () => {
  it('reads only physical IDs in the same parent and keeps each original child identity', async () => {
    const { reader, search } = fixture();
    expect(
      (await reader.read('doc', 2, 'gen', 1, '正文1')).map(
        (x) => x.chunkIndex,
      ),
    ).toEqual([2, 0, 3]);
    expect(search.mock.calls[0][0].query.ids.values).toEqual([
      'doc:v2:c1:gen',
    ]);
    expect(search.mock.calls[1][0].query.ids.values).toEqual([
      'doc:v2:c2:gen',
      'doc:v2:c0:gen',
      'doc:v2:c3:gen',
    ]);
  });
  it('keeps legacy generations child-only without inventing parent boundaries', async () => {
    const { reader, search } = fixture();
    const old = hit(1);
    delete (old._source.ingestion as any).parentSection;
    search.mockResolvedValueOnce({ hits: { hits: [old] } });
    expect(await reader.read('doc', 2, 'gen', 1, '正文1')).toEqual([]);
    expect(search).toHaveBeenCalledOnce();
  });
  it.each([
    'body',
    'version',
    'generation',
    'section',
    'duplicate',
    'missing',
  ])(
    'rejects %s corruption rather than returning mixed evidence',
    async (kind) => {
      const { reader, search } = fixture();
      const rows = [hit(2), hit(0), hit(3)];
      if (kind === 'body') rows[0]._source.content = 'corrupt';
      if (kind === 'version') rows[0]._source.document_version = 9;
      if (kind === 'generation')
        rows[0]._source.generation_id = 'other';
      if (kind === 'section')
        rows[0]._source.ingestion.parentSection = {
          ...parent,
          id: 'b'.repeat(64),
        };
      if (kind === 'duplicate') rows[0] = rows[1];
      if (kind === 'missing') rows.pop();
      search
        .mockResolvedValueOnce({ hits: { hits: [hit(1)] } })
        .mockResolvedValueOnce({ hits: { hits: rows } });
      await expect(
        reader.read('doc', 2, 'gen', 1, '正文1'),
      ).rejects.toThrow();
    },
  );
  it('does not issue an unbounded fixed parent query and propagates index failures', async () => {
    const { reader, search } = fixture();
    const anchor = hit(1);
    anchor._source.ingestion.parentSection = {
      ...parent,
      lastChunk: 1000000,
    };
    search.mockResolvedValueOnce({ hits: { hits: [anchor] } });
    expect(await reader.read('doc', 2, 'gen', 1, '正文1')).toEqual([]);
    expect(search).toHaveBeenCalledOnce();
    search.mockRejectedValueOnce(new Error('unavailable'));
    await expect(
      reader.read('doc', 2, 'gen', 1, '正文1'),
    ).rejects.toThrow('unavailable');
  });
});
