import { RagGenerationWriter } from './rag-generation.writer';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  VectorIndexService,
  VectorChunkInput,
  VectorChunkSearchInput,
  VectorChunkSearchItem,
  KeywordChunkSearchInput,
} from '../vector-index/vector-index.service';
import {
  VectorRouteStore,
  VectorCollection,
} from '../../indexing/vector-route.store';
import { VectorGenerationProofStore } from '../../indexing/vector-generation-proof.store';
import { EmbeddingService } from '../embedding/embedding.service';
import { MilvusCatalogAdapter } from './milvus-catalog.adapter';
import { snapshotKey } from '../../retrieval/milvus/vector-contract';
import type { Document } from '../../documents/entities/document.entity';
@Injectable()
export class RagIndexGateway {
  constructor(
    private readonly es: VectorIndexService,
    private readonly routes: VectorRouteStore,
    private readonly proofs: VectorGenerationProofStore,
    private readonly catalog: MilvusCatalogAdapter,
    private readonly embedding: EmbeddingService,
    private readonly source: DataSource,
    private readonly writer: RagGenerationWriter,
  ) {}
  private check(target: VectorCollection): void {
    if (
      !this.embedding.fingerprint ||
      target.space_id !== this.embedding.fingerprint ||
      target.dimensions !== this.embedding.dimensions
    )
      throw new Error('VECTOR_SPACE_MISMATCH');
  }
  async stageChunks(
    documentId: string,
    generation: string,
    chunks: VectorChunkInput[],
    document?: Document,
  ): Promise<void> {
    return this.writer.stage(documentId, generation, chunks, document);
  }
  async searchChunks(
    input: VectorChunkSearchInput,
  ): Promise<VectorChunkSearchItem[]> {
    const route = await this.routes.current();
    if (!route) return this.es.searchChunks(input);
    this.check(route);
    const snapshots = await this.routes.snapshots(input.allowedDocumentIds);
    if (route.backend === 'elasticsearch') return this.es.searchChunks(input);
    await this.proofs.verifyAll(this.source.manager, snapshots, route);
    const store = await this.catalog.collection(route);
    const hits = [];
    for (let offset = 0; offset < snapshots.length; offset += 1000)
      hits.push(
        ...(await store.search(
          input.queryVector,
          input.topK,
          snapshots.slice(offset, offset + 1000),
        )),
      );
    const selected = hits
      .sort(
        (a, b) => b.score - a.score || a.physicalId.localeCompare(b.physicalId),
      )
      .slice(0, input.topK);
    const hydrated = await this.es.hydrateChunks(selected);
    const current = new Set(
      (await this.routes.snapshots(input.allowedDocumentIds)).map(snapshotKey),
    );
    return hydrated
      .filter((h) => current.has(snapshotKey(h)))
      .map((h) => ({
        id: h.physicalId,
        documentId: h.documentId,
        version: h.version,
        generation: h.generation,
        chunkIndex: h.chunkIndex,
        content: h.content,
        score: h.score,
      }));
  }
  searchKeywordChunks(
    input: KeywordChunkSearchInput,
  ): Promise<VectorChunkSearchItem[]> {
    return this.es.searchKeywordChunks(input);
  }
  async discardGeneration(
    pipeline: 'search' | 'rag',
    generation: string,
  ): Promise<void> {
    if (pipeline === 'rag' && !this.routes.legacy) {
      const active = await this.source.query(
        'SELECT 1 FROM kh_index_head WHERE generation=$1',
        [generation],
      );
      if (active.length) return;
    }
    await this.es.discardGeneration(pipeline, generation);
    if (pipeline !== 'rag' || this.routes.legacy) return;
    const targets: VectorCollection[] = await this.source.query(
      'SELECT * FROM kh_vector_collection ORDER BY name',
    );
    for (const target of targets)
      await (
        await this.catalog.collection(target)
      ).removeGeneration(generation);
    await this.proofs.remove(generation);
  }
  async deleteDocument(id: string, pipeline: 'search' | 'rag'): Promise<void> {
    await this.es.deleteDocument(id, pipeline);
    if (pipeline !== 'rag' || this.routes.legacy) return;
    const rows = await this.source.query(
      `SELECT 1 FROM kh_index_head WHERE document_id=$1 AND pipeline='rag' AND deleted
      AND NOT EXISTS(SELECT 1 FROM kh_document WHERE id=$1)`,
      [id],
    );
    if (!rows.length) return;
    const targets: VectorCollection[] = await this.source.query(
      'SELECT * FROM kh_vector_collection ORDER BY name',
    );
    for (const target of targets)
      await (await this.catalog.collection(target)).removeDocument(id);
    await this.source.query(
      'DELETE FROM kh_vector_generation WHERE document_id=$1',
      [id],
    );
  }
}
