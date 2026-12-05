import { createHash } from 'node:crypto';
import type { Client } from '@elastic/elasticsearch';
import {
  ParentChunk,
  parentChunkIndexes,
  parentSectionSchema,
} from '../../rag/parent-context/parent-chunk.types';

// Exact physical IDs avoid a separate parent index and inherit generation cleanup.
export class ElasticsearchParentReader {
  constructor(
    private readonly client: Client,
    private readonly index: string,
  ) {}

  async read(
    documentId: string,
    version: number,
    generation: string,
    anchor: number,
    content: string,
  ): Promise<ParentChunk[]> {
    const id = (i: number) =>
      `${documentId}:v${version}:c${i}:${generation}`;
    const read = async (indexes: number[]) => {
      const result = await this.client.search<Record<string, any>>({
        index: this.index,
        size: indexes.length,
        _source: [
          'document_id',
          'document_version',
          'generation_id',
          'chunk_index',
          'content',
          'ingestion',
        ],
        query: { ids: { values: indexes.map(id) } },
      });
      return result.hits.hits;
    };
    const hits = await read([anchor]);
    if (!hits.length) return [];
    const decode = (hit: (typeof hits)[number]): ParentChunk => {
      const row = hit._source!;
      const parent = parentSectionSchema.parse(
        row?.ingestion?.parentSection,
      );
      if (
        row.document_id !== documentId ||
        row.document_version !== version ||
        row.generation_id !== generation ||
        !Number.isSafeInteger(row.chunk_index) ||
        row.chunk_index < parent.firstChunk ||
        row.chunk_index > parent.lastChunk ||
        hit._id !== id(row.chunk_index) ||
        typeof row.content !== 'string' ||
        row.ingestion.contentHash !==
          createHash('sha256').update(row.content).digest('hex')
      )
        throw new Error('Parent chunk identity or digest mismatch');
      return {
        id: hit._id!,
        documentId,
        version,
        generation,
        chunkIndex: row.chunk_index,
        content: row.content,
        parent,
      };
    };
    // Old generations remain valid child-only sources until explicitly rebuilt.
    if (!hits[0]._source?.ingestion?.parentSection) return [];
    const source = decode(hits[0]);
    if (source.chunkIndex !== anchor || source.content !== content)
      throw new Error('Parent anchor mismatch');
    const indexes = parentChunkIndexes(source.parent, anchor);
    if (!indexes.length) return [];
    const found = (await read(indexes)).map(decode);
    if (
      found.length !== indexes.length ||
      new Set(found.map((x) => x.chunkIndex)).size !== indexes.length ||
      found.some(
        (x) =>
          !indexes.includes(x.chunkIndex) ||
          JSON.stringify(x.parent) !== JSON.stringify(source.parent),
      )
    )
      throw new Error('Parent section incomplete or inconsistent');
    return indexes.map((index) =>
      found.find((row) => row.chunkIndex === index)!,
    );
  }
}
