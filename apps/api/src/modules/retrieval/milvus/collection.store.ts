import { ConsistencyLevelEnum, MilvusClient } from '@zilliz/milvus2-sdk-node';
import {
  assertChunk,
  assertChunkMetadata,
  isUuid,
  assertSnapshot,
  snapshotKey,
  assertVector,
  compatibleCosine,
  shadowKey,
  ShadowChunk,
  ShadowHit,
  ShadowSnapshot,
} from './vector-contract';
import {
  SHADOW_FIELDS,
  milvusSuccess,
  shadowSchema,
  validateShadowSchema,
} from './collection-schema';

const quote = (value: string) => JSON.stringify(value);
const fields = SHADOW_FIELDS.filter((name) => name !== 'embedding');
export class MilvusCollectionStore {
  private initialized = false;
  constructor(
    private readonly client: MilvusClient,
    readonly collection: string,
    readonly dimensions: number,
    readonly spaceId: string,
    private readonly kind: 'shadow' | 'vector' = 'shadow',
  ) {
    shadowSchema(collection, dimensions, spaceId, kind);
    // SDK connects eagerly. Observe that promise now, then surface failure in initialize.
    void this.client.connectPromise?.catch(() => undefined);
  }
  static connect(
    address: string,
    collection: string,
    dimensions: number,
    spaceId: string,
    token?: string,
  ) {
    const client = new MilvusClient({
      address,
      token,
      timeout: 10000,
      maxRetries: 0,
      telemetry: { enabled: false },
    });
    return new MilvusCollectionStore(client, collection, dimensions, spaceId);
  }
  async initialize(allowCreate = true): Promise<void> {
    this.initialized = false;
    await this.client.connectPromise;
    const schema = shadowSchema(
      this.collection,
      this.dimensions,
      this.spaceId,
      this.kind,
    );
    const exists = await this.client.hasCollection({
      collection_name: this.collection,
    });
    milvusSuccess(exists);
    if (!exists.value) {
      if (!allowCreate) throw new Error('VECTOR_COLLECTION_RESTORE_REQUIRED');
      milvusSuccess(await this.client.createCollection(schema));
    }
    const description = await this.client.describeCollection({
      collection_name: this.collection,
    });
    milvusSuccess(description);
    validateShadowSchema(description.schema, schema);
    // Idempotently finish index creation after a previous interrupted initialize.
    milvusSuccess(
      await this.client.createIndex({
        collection_name: this.collection,
        field_name: 'embedding',
        index_type: 'FLAT',
        metric_type: 'COSINE',
        index_name: 'shadow_cosine',
      }),
    );
    const indexes = await this.client.describeIndex({
      collection_name: this.collection,
      index_name: 'shadow_cosine',
    });
    milvusSuccess(indexes);
    const index = indexes.index_descriptions.find(
      (value) => value.field_name === 'embedding',
    );
    const params = Object.fromEntries(
      (index?.params ?? []).map((p) => [p.key, p.value]),
    );
    if (params.index_type !== 'FLAT' || params.metric_type !== 'COSINE')
      throw new Error('Shadow index mismatch');
    const deadline = Date.now() + 30000;
    milvusSuccess(
      await this.client.loadCollectionAsync({
        collection_name: this.collection,
      }),
    );
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0)
        throw new Error('Shadow collection load deadline exceeded');
      const progress = await this.client.getLoadingProgress({
        collection_name: this.collection,
        timeout: Math.min(10000, remaining),
      });
      milvusSuccess(progress);
      const percent = Number(progress.progress);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100)
        throw new Error('Invalid shadow loading progress');
      if (percent === 100) break;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(200, Math.max(0, deadline - Date.now()))),
      );
    }
    this.initialized = true;
  }
  private ready(): void {
    if (!this.initialized) throw new Error('Shadow collection not initialized');
  }
  async upsert(chunks: ShadowChunk[]): Promise<void> {
    this.ready();
    for (const chunk of chunks)
      assertChunk(chunk, this.dimensions, this.spaceId);
    if (new Set(chunks.map(shadowKey)).size !== chunks.length)
      throw new Error('Duplicate shadow primary key');
    for (let offset = 0; offset < chunks.length; offset += 100) {
      const data = chunks.slice(offset, offset + 100).map((chunk) => ({
        id: shadowKey(chunk),
        document_id: chunk.documentId,
        version: chunk.version,
        content_id: chunk.contentId,
        generation: chunk.generation,
        physical_id: chunk.physicalId,
        logical_id: chunk.logicalChunkId,
        chunk_index: chunk.chunkIndex,
        content: chunk.content,
        content_hash: chunk.contentHash,
        space_id: chunk.embeddingSpaceId,
        embedding: chunk.embedding,
      }));
      const result = await this.client.upsert({
        collection_name: this.collection,
        data,
      });
      milvusSuccess(result);
      if (result.err_index?.length || Number(result.upsert_cnt) !== data.length)
        throw new Error('Partial Milvus shadow upsert');
    }
  }
  private filter(snapshots: ShadowSnapshot[]): string {
    if (snapshots.length > 1000) throw new Error('Shadow scope too large');
    snapshots.forEach(assertSnapshot);
    return `space_id == ${quote(this.spaceId)} && (${snapshots
      .map(
        (s) =>
          `(document_id == ${quote(s.documentId)} && version == ${s.version} && content_id == ${quote(s.contentId)} && generation == ${quote(s.generation)})`,
      )
      .join(' || ')})`;
  }
  private metadata(row: Record<string, any>): Omit<ShadowChunk, 'embedding'> {
    const chunk: Omit<ShadowChunk, 'embedding'> = {
      documentId: row.document_id,
      version: row.version,
      contentId: row.content_id,
      generation: row.generation,
      physicalId: row.physical_id,
      logicalChunkId: row.logical_id,
      chunkIndex: row.chunk_index,
      content: row.content,
      contentHash: row.content_hash,
      embeddingSpaceId: row.space_id,
    };
    assertChunkMetadata(chunk, this.spaceId);
    if (row.id !== shadowKey(chunk))
      throw new Error('Milvus shadow returned mismatched key');
    return chunk;
  }
  async read(snapshot: ShadowSnapshot): Promise<ShadowChunk[]> {
    this.ready();
    const chunks: ShadowChunk[] = [];
    for (let offset = 0; ; offset += 200) {
      const result = await this.client.query({
        collection_name: this.collection,
        filter: this.filter([snapshot]),
        output_fields: [...fields, 'embedding'],
        limit: 200,
        offset,
        consistency_level: ConsistencyLevelEnum.Strong,
      });
      milvusSuccess(result);
      chunks.push(
        ...result.data.map((row) => {
          const chunk = { ...this.metadata(row), embedding: row.embedding };
          assertChunk(chunk, this.dimensions, this.spaceId);
          if (snapshotKey(chunk) !== snapshotKey(snapshot))
            throw new Error('Out-of-scope Milvus row');
          return chunk;
        }),
      );
      if (chunks.length > 5000)
        throw new Error('Shadow read exceeds document budget');
      if (result.data.length < 200) break;
    }
    if (new Set(chunks.map(shadowKey)).size !== chunks.length)
      throw new Error('Duplicate Milvus read');
    return chunks;
  }
  async search(
    vector: number[],
    topK: number,
    snapshots: ShadowSnapshot[],
  ): Promise<ShadowHit[]> {
    this.ready();
    assertVector(vector, this.dimensions);
    if (!Number.isSafeInteger(topK) || topK < 1 || topK > 100)
      throw new Error('Invalid shadow TopK');
    if (!snapshots.length) return [];
    const result = await this.client.search({
      collection_name: this.collection,
      data: vector,
      limit: topK,
      metric_type: 'COSINE',
      filter: this.filter(snapshots),
      output_fields: fields,
      consistency_level: ConsistencyLevelEnum.Strong,
    });
    milvusSuccess(result);
    const scope = new Set(snapshots.map(snapshotKey));
    const hits = result.results.map((row: Record<string, any>) => {
      const chunk = this.metadata(row);
      if (!scope.has(snapshotKey(chunk)))
        throw new Error('Out-of-scope Milvus hit');
      return {
        ...chunk,
        rawScore: row.score,
        score: compatibleCosine(row.score),
      };
    });
    if (hits.length > topK || new Set(hits.map(shadowKey)).size !== hits.length)
      throw new Error('Invalid Milvus result set');
    return hits;
  }

  async remove(snapshot: ShadowSnapshot): Promise<void> {
    this.ready();
    milvusSuccess(
      await this.client.delete({
        collection_name: this.collection,
        filter: this.filter([snapshot]),
      }),
    );
    if ((await this.read(snapshot)).length)
      throw new Error('Shadow cleanup not yet visible');
  }
  async removeDocument(documentId: string): Promise<void> {
    this.ready();
    if (!isUuid(documentId)) throw new Error('Invalid shadow document ID');
    const filter = `document_id == ${quote(documentId)} && space_id == ${quote(this.spaceId)}`;
    milvusSuccess(
      await this.client.delete({ collection_name: this.collection, filter }),
    );
    const result = await this.client.query({
      collection_name: this.collection,
      filter,
      output_fields: ['id'],
      limit: 1,
      consistency_level: ConsistencyLevelEnum.Strong,
    });
    milvusSuccess(result);
    if (result.data.length)
      throw new Error('Shadow document cleanup not yet visible');
  }
  async removeGeneration(generation: string): Promise<void> {
    this.ready();
    if (!isUuid(generation)) throw new Error('Invalid vector generation');
    const filter = `generation == ${quote(generation)} && space_id == ${quote(this.spaceId)}`;
    milvusSuccess(
      await this.client.delete({ collection_name: this.collection, filter }),
    );
    const result = await this.client.query({
      collection_name: this.collection,
      filter,
      output_fields: ['id'],
      limit: 1,
      consistency_level: ConsistencyLevelEnum.Strong,
    });
    milvusSuccess(result);
    if (result.data.length)
      throw new Error('Vector generation cleanup not visible');
  }
  async close(): Promise<void> {
    this.initialized = false;
    await this.client.closeConnection();
  }
  async drop(): Promise<void> {
    // Collection name and fingerprint ownership were checked during initialize.
    this.ready();
    milvusSuccess(
      await this.client.dropCollection({ collection_name: this.collection }),
    );
    this.initialized = false;
  }
}
