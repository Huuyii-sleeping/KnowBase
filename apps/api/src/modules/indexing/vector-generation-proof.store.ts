import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { VectorRouteStore, VectorCollection } from './vector-route.store';
import type { ShadowSnapshot } from '../retrieval/milvus/vector-contract';
export interface VectorProof extends ShadowSnapshot {
  collection: string;
  spaceId: string;
  count: number;
  digest: string;
}
@Injectable()
export class VectorGenerationProofStore {
  constructor(
    private readonly source: DataSource,
    private readonly routes: VectorRouteStore,
  ) {}
  async record(proof: VectorProof): Promise<void> {
    const rows = await this.source.query(
      `INSERT INTO kh_vector_generation
      (generation,collection_name,document_id,version,content_id,space_id,chunk_count,digest)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(generation,collection_name) DO UPDATE
      SET verified_at=clock_timestamp() WHERE kh_vector_generation.document_id=EXCLUDED.document_id
      AND kh_vector_generation.version=EXCLUDED.version AND kh_vector_generation.content_id=EXCLUDED.content_id
      AND kh_vector_generation.space_id=EXCLUDED.space_id AND kh_vector_generation.chunk_count=EXCLUDED.chunk_count
      AND kh_vector_generation.digest=EXCLUDED.digest RETURNING generation`,
      [
        proof.generation,
        proof.collection,
        proof.documentId,
        proof.version,
        proof.contentId,
        proof.spaceId,
        proof.count,
        proof.digest,
      ],
    );
    if (rows.length !== 1) throw new Error('VECTOR_GENERATION_IMMUTABLE');
  }
  async assertIdentity(
    snapshot: ShadowSnapshot,
    digest: string,
  ): Promise<void> {
    const rows = await this.source.query(
      `SELECT 1 FROM kh_vector_generation WHERE generation=$1
      AND (document_id<>$2 OR version<>$3 OR content_id<>$4 OR digest<>$5) LIMIT 1`,
      [
        snapshot.generation,
        snapshot.documentId,
        snapshot.version,
        snapshot.contentId,
        digest,
      ],
    );
    if (rows.length) throw new Error('VECTOR_GENERATION_IMMUTABLE');
  }
  async verify(
    manager: EntityManager,
    snapshot: ShadowSnapshot,
    target: VectorCollection,
  ): Promise<void> {
    await this.verifyAll(manager, [snapshot], target);
  }
  async verifyAll(
    manager: EntityManager,
    snapshots: ShadowSnapshot[],
    target: VectorCollection,
  ): Promise<void> {
    if (!snapshots.length) return;
    const [row] = await manager.query(
      `SELECT count(*)::int AS n FROM jsonb_to_recordset($1::jsonb)
      AS s("documentId" uuid, version integer, "contentId" uuid,generation uuid)
      JOIN kh_vector_generation p ON p.generation=s.generation AND p.document_id=s."documentId"
      AND p.version=s.version AND p.content_id=s."contentId" AND p.collection_name=$2 AND p.space_id=$3`,
      [JSON.stringify(snapshots), target.name, target.space_id],
    );
    if (row.n !== snapshots.length)
      throw new Error('VECTOR_COMPLETION_BARRIER');
  }
  async activation(
    manager: EntityManager,
    snapshot: ShadowSnapshot,
  ): Promise<void> {
    const route = await this.routes.current(manager, true);
    if (!route) return;
    for (const target of await this.routes.targets(manager))
      await this.verify(manager, snapshot, target);
  }
  async remove(generation: string, collection?: string): Promise<void> {
    await this.source.query(
      'DELETE FROM kh_vector_generation WHERE generation=$1 AND ($2::text IS NULL OR collection_name=$2)',
      [generation, collection ?? null],
    );
  }
}
