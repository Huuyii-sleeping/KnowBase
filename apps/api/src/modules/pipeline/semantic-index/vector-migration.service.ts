import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { VectorIndexService } from '../vector-index/vector-index.service';
import { MilvusCatalogAdapter } from './milvus-catalog.adapter';
import {
  VectorRouteStore,
  VectorCollection,
} from '../../indexing/vector-route.store';
import { VectorGenerationProofStore } from '../../indexing/vector-generation-proof.store';
import {
  chunksDigest,
  snapshotKey,
  ShadowSnapshot,
} from '../../retrieval/milvus/vector-contract';
@Injectable()
export class VectorMigrationService {
  constructor(
    private readonly source: DataSource,
    private readonly routes: VectorRouteStore,
    private readonly proofs: VectorGenerationProofStore,
    private readonly es: VectorIndexService,
    private readonly catalog: MilvusCatalogAdapter,
  ) {}
  async target(name: string): Promise<VectorCollection> {
    const [target] = await this.source.query(
      'SELECT * FROM kh_vector_collection WHERE name=$1',
      [name],
    );
    if (!target) throw new Error('VECTOR_COLLECTION_NOT_REGISTERED');
    return target;
  }
  async backfill(documentId: string, name: string): Promise<boolean> {
    const target = await this.target(name);
    if (target.state !== 'building')
      throw new Error('VECTOR_COLLECTION_NOT_BUILDING');
    const [snapshot] = await this.routes.snapshots([documentId]);
    if (!snapshot) return false;
    const prior = await this.source.query(
      'SELECT chunk_count FROM kh_vector_generation WHERE generation=$1 LIMIT 1',
      [snapshot.generation],
    );
    const chunks = await this.es.exportChunks(
      snapshot,
      prior[0]?.chunk_count === 0,
      target.space_id,
    );
    const store = await this.catalog.collection(target);
    await store.upsert(chunks);
    const read = await store.read(snapshot),
      digest = chunksDigest(chunks);
    if (read.length !== chunks.length || chunksDigest(read) !== digest)
      throw new Error('VECTOR_BACKFILL_READBACK');
    // No official head is rewritten; a source changed in flight stays ineligible.
    const [current] = await this.routes.snapshots([documentId]);
    if (!current || snapshotKey(current) !== snapshotKey(snapshot)) {
      await store.remove(snapshot);
      return false;
    }
    await this.proofs.record({
      ...snapshot,
      collection: name,
      spaceId: target.space_id,
      count: chunks.length,
      digest,
    });
    return true;
  }
  async verify(
    target: VectorCollection,
    snapshots: ShadowSnapshot[],
    milvus = true,
  ): Promise<void> {
    await this.proofs.verifyAll(this.source.manager, snapshots, target);
    const store = milvus ? await this.catalog.collection(target) : undefined;
    for (const snapshot of snapshots) {
      const es = await this.es.exportChunks(snapshot, true, target.space_id),
        digest = chunksDigest(es);
      const [proof] = await this.source.query(
        'SELECT digest,chunk_count FROM kh_vector_generation WHERE generation=$1 AND collection_name=$2',
        [snapshot.generation, target.name],
      );
      if (!proof || proof.digest !== digest || proof.chunk_count !== es.length)
        throw new Error('VECTOR_ES_RESTORE_REQUIRED');
      if (store) {
        const rows = await store.read(snapshot);
        if (rows.length !== es.length || chunksDigest(rows) !== digest)
          throw new Error('VECTOR_MILVUS_RESTORE_REQUIRED');
      }
    }
  }
}
