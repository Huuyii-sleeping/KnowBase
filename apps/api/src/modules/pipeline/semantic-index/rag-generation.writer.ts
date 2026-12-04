import { Injectable } from '@nestjs/common';
import {
  VectorIndexService,
  VectorChunkInput,
} from '../vector-index/vector-index.service';
import { VectorRouteStore } from '../../indexing/vector-route.store';
import { VectorGenerationProofStore } from '../../indexing/vector-generation-proof.store';
import { EmbeddingService } from '../embedding/embedding.service';
import { MilvusCatalogAdapter } from './milvus-catalog.adapter';
import {
  ShadowChunk,
  chunksDigest,
  assertChunk,
} from '../../retrieval/milvus/vector-contract';
import type { Document } from '../../documents/entities/document.entity';
@Injectable()
export class RagGenerationWriter {
  constructor(
    private readonly es: VectorIndexService,
    private readonly routes: VectorRouteStore,
    private readonly proofs: VectorGenerationProofStore,
    private readonly catalog: MilvusCatalogAdapter,
    private readonly embedding: EmbeddingService,
  ) {}
  async stage(
    documentId: string,
    generation: string,
    chunks: VectorChunkInput[],
    document?: Document,
  ): Promise<void> {
    if (this.routes.legacy) {
      await this.es.stageChunks(documentId, generation, chunks);
      return;
    }
    if (!document || document.id !== documentId)
      throw new Error('VECTOR_SNAPSHOT_REQUIRED');
    const snapshot = {
      documentId,
      version: document.version,
      contentId: document.contentId,
      generation,
    };
    const targets = await this.routes.targets();
    for (const target of targets)
      if (
        target.space_id !== this.embedding.fingerprint ||
        target.dimensions !== this.embedding.dimensions
      )
        throw new Error('VECTOR_SPACE_MISMATCH');
    const rows: ShadowChunk[] = chunks.map((c) => ({
      ...snapshot,
      logicalChunkId: c.id,
      physicalId: `${c.id}:${generation}`,
      chunkIndex: c.chunkIndex,
      content: c.content,
      contentHash: c.metadata?.contentHash!,
      embedding: c.embedding,
      embeddingSpaceId: c.metadata?.embeddingFingerprint!,
    }));
    rows.forEach((row) =>
      assertChunk(row, this.embedding.dimensions, this.embedding.fingerprint!),
    );
    const digest = chunksDigest(rows);
    await this.proofs.assertIdentity(snapshot, digest);
    await this.es.stageChunks(documentId, generation, chunks);
    const exported = await this.es.exportChunks(
      snapshot,
      true,
      this.embedding.fingerprint!,
    );
    if (exported.length !== rows.length || chunksDigest(exported) !== digest)
      throw new Error('ES_VECTOR_READBACK_MISMATCH');
    for (const target of targets) {
      const store = await this.catalog.collection(target);
      await store.upsert(rows);
      const read = await store.read(snapshot);
      if (read.length !== rows.length || chunksDigest(read) !== digest)
        throw new Error('MILVUS_VECTOR_READBACK_MISMATCH');
      await this.proofs.record({
        ...snapshot,
        collection: target.name,
        spaceId: target.space_id,
        count: rows.length,
        digest,
      });
    }
  }
}
