import type { Client } from '@elastic/elasticsearch';
import {
  assertChunk,
  assertSnapshot,
  ShadowHit,
  ShadowChunk,
  ShadowSnapshot,
} from './shadow-contract';

/** Read-only export; never regenerates embeddings or touches ES mappings. */
export class ElasticsearchShadowExporter {
  constructor(
    private readonly client: Client,
    private readonly index: string,
    private readonly dimensions: number,
    private readonly spaceId: string,
    private readonly maxChunks = 5000,
  ) {}

  async hydrate(hits: ShadowHit[]): Promise<ShadowHit[]> {
    if (!hits.length) return [];
    const result = await this.client.mget<Record<string, any>>({
      index: this.index,
      ids: hits.map((hit) => hit.physicalId),
    });
    return hits.map((hit, index) => {
      const doc = result.docs[index];
      if (!('found' in doc) || !doc.found || !doc._source)
        throw new Error('Shadow source no longer readable');
      const row = doc._source;
      const chunk: ShadowChunk = {
        ...hit,
        content: row.content,
        contentHash: row.ingestion?.contentHash,
        embedding: row.embedding,
        embeddingSpaceId: row.ingestion?.embeddingFingerprint,
      };
      assertChunk(chunk, this.dimensions, this.spaceId);
      if (
        doc._id !== hit.physicalId ||
        row.document_id !== hit.documentId ||
        row.document_version !== hit.version ||
        row.generation_id !== hit.generation ||
        row.chunk_index !== hit.chunkIndex ||
        chunk.contentHash !== hit.contentHash
      )
        throw new Error('Shadow source identity mismatch');
      return { ...hit, content: chunk.content };
    });
  }

  async capture(
    snapshot: ShadowSnapshot,
    allowEmpty = false,
  ): Promise<ShadowChunk[]> {
    assertSnapshot(snapshot);
    const opened = await this.client.openPointInTime({
      index: this.index,
      keep_alive: '1m',
    });
    let pit = opened.id;
    const chunks: ShadowChunk[] = [];
    const seen = new Set<string>();
    let after: Array<string | number | null> | undefined;
    let expected: number | undefined;
    try {
      while (true) {
        const result = await this.client.search<Record<string, any>>({
          pit: { id: pit, keep_alive: '1m' },
          size: 200,
          track_total_hits: true,
          sort: [{ _shard_doc: 'asc' }],
          ...(after ? { search_after: after } : {}),
          query: {
            bool: {
              filter: [
                { term: { document_id: snapshot.documentId } },
                { term: { document_version: snapshot.version } },
                { term: { generation_id: snapshot.generation } },
              ],
            },
          },
        });
        pit = result.pit_id ?? pit;
        const total = result.hits.total;
        if (typeof total === 'object' && total.relation !== 'eq')
          throw new Error('Truncated shadow export');
        const count = typeof total === 'number' ? total : total?.value;
        if (expected !== undefined && count !== expected)
          throw new Error('Shadow export count changed');
        expected ??= typeof total === 'number' ? total : total?.value;
        if (expected === undefined || expected > this.maxChunks)
          throw new Error('Shadow export exceeds document budget');
        for (const hit of result.hits.hits) {
          const row = hit._source!;
          const physicalId = hit._id!;
          const chunk: ShadowChunk = {
            ...snapshot,
            physicalId,
            logicalChunkId: `${snapshot.documentId}:v${snapshot.version}:c${row.chunk_index}`,
            chunkIndex: row.chunk_index,
            content: row.content,
            contentHash: row.ingestion?.contentHash,
            embedding: row.embedding,
            embeddingSpaceId: row.ingestion?.embeddingFingerprint,
          };
          assertChunk(chunk, this.dimensions, this.spaceId);
          if (
            row.document_id !== snapshot.documentId ||
            row.document_version !== snapshot.version ||
            row.generation_id !== snapshot.generation ||
            seen.has(physicalId)
          )
            throw new Error('Shadow export identity mismatch');
          seen.add(physicalId);
          chunks.push(chunk);
          if (chunks.length > this.maxChunks)
            throw new Error('Shadow export exceeds document budget');
        }
        if (!result.hits.hits.length) break;
        after = result.hits.hits.at(-1)!.sort;
        if (!after) throw new Error('Shadow export cursor missing');
      }
      if ((!allowEmpty && !chunks.length) || chunks.length !== expected)
        throw new Error('Incomplete shadow export');
      return chunks;
    } finally {
      await this.client.closePointInTime({ id: pit });
    }
  }
}
