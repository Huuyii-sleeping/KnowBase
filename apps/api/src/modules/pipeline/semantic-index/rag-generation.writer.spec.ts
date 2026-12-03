import { describe, it, expect, vi } from 'vitest';
vi.mock('../../documents/entities/document.entity', () => ({
  Document: class {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
import { RagGenerationWriter } from './rag-generation.writer';
import { hashText } from '../../retrieval/milvus/vector-contract';
const id = '11111111-1111-4111-8111-111111111111',
  g = '22222222-2222-4222-8222-222222222222',
  space = hashText('fixture');
function fixture() {
  const doc = { id, version: 1, contentId: id },
    target = { name: 'target', space_id: space, dimensions: 2 };
  const input = {
    id: `${id}:v1:c0`,
    documentId: id,
    version: 1,
    chunkIndex: 0,
    content: '证据',
    embedding: [1, 0],
    metadata: { contentHash: hashText('证据'), embeddingFingerprint: space },
  };
  const chunk = {
    documentId: id,
    version: 1,
    contentId: id,
    generation: g,
    physicalId: `${input.id}:${g}`,
    logicalChunkId: input.id,
    chunkIndex: 0,
    content: input.content,
    contentHash: input.metadata.contentHash,
    embedding: input.embedding,
    embeddingSpaceId: space,
  };
  const events: string[] = [];
  const es = {
    stageChunks: vi.fn(async () => {
      events.push('es-write');
    }),
    exportChunks: vi.fn(async () => {
      events.push('es-read');
      return [chunk];
    }),
  };
  const store = {
    upsert: vi.fn(async () => {
      events.push('mv-write');
    }),
    read: vi.fn(async () => {
      events.push('mv-read');
      return [chunk];
    }),
  };
  const routes = {
    legacy: false,
    targets: vi.fn().mockResolvedValue([target]),
  };
  const proofs = {
    assertIdentity: vi.fn(),
    record: vi.fn(async () => {
      events.push('proof');
    }),
  };
  const writer = new RagGenerationWriter(
    es as any,
    routes as any,
    proofs as any,
    { collection: async () => store } as any,
    { fingerprint: space, dimensions: 2 } as any,
  );
  return {
    doc,
    input,
    chunk,
    es,
    store,
    routes,
    proofs,
    writer,
    events,
    target,
  };
}
describe('dual vector write barrier', () => {
  it('records completion only after both readbacks pass', async () => {
    const f = fixture();
    await f.writer.stage(id, g, [f.input] as any, f.doc as any);
    expect(f.events).toEqual([
      'es-write',
      'es-read',
      'mv-write',
      'mv-read',
      'proof',
    ]);
  });
  it.each([
    'es-write',
    'es-read',
    'mv-write',
    'mv-read',
    'space',
    'snapshot',
    'content',
  ])('blocks proof on %s failure', async (mode) => {
    const f = fixture();
    if (mode === 'es-write') f.es.stageChunks.mockRejectedValue(Error('fail'));
    if (mode === 'es-read') f.es.exportChunks.mockResolvedValue([]);
    if (mode === 'mv-write') f.store.upsert.mockRejectedValue(Error('fail'));
    if (mode === 'mv-read') f.store.read.mockResolvedValue([]);
    if (mode === 'space') f.target.space_id = hashText('wrong');
    if (mode === 'content') f.input.content = 'changed';
    await expect(
      f.writer.stage(
        id,
        g,
        [f.input] as any,
        mode === 'snapshot' ? undefined : (f.doc as any),
      ),
    ).rejects.toThrow();
    expect(f.proofs.record).not.toHaveBeenCalled();
  });
  it('validates empty generations through both readbacks', async () => {
    const f = fixture();
    f.es.exportChunks.mockResolvedValue([]);
    f.store.read.mockResolvedValue([]);
    await f.writer.stage(id, g, [], f.doc as any);
    expect(f.proofs.record).toHaveBeenCalledWith(
      expect.objectContaining({ count: 0 }),
    );
  });
  it('keeps explicit legacy mode separate from managed rollback', async () => {
    const f = fixture();
    f.routes.legacy = true;
    await f.writer.stage('legacy', 'g', []);
    expect(f.routes.targets).not.toHaveBeenCalled();
    expect(f.store.upsert).not.toHaveBeenCalled();
  });
});
