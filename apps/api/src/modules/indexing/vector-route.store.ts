import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
export interface VectorCollection {
  name: string;
  space_id: string;
  dimensions: number;
  state: string;
}
export interface VectorRoute extends VectorCollection {
  backend: 'elasticsearch' | 'milvus';
  epoch: string;
}
@Injectable()
export class VectorRouteStore {
  readonly legacy: boolean;
  constructor(
    private readonly source: DataSource,
    config: ConfigService,
  ) {
    const backend = config.get('RAG_VECTOR_BACKEND', 'milvus');
    if (!['milvus', 'elasticsearch'].includes(backend))
      throw new Error('Invalid RAG_VECTOR_BACKEND');
    this.legacy = backend === 'elasticsearch';
  }
  async current(
    manager: EntityManager = this.source.manager,
    lock = false,
  ): Promise<VectorRoute | null> {
    if (this.legacy) return null; // Explicit pre-migration/test mode only, never automatic failure fallback.
    const [row] =
      await manager.query(`SELECT c.*,r.backend,r.epoch FROM kh_vector_route r
      JOIN kh_vector_collection c ON c.name=r.collection_name WHERE r.id=1 ${lock ? 'FOR SHARE OF r' : ''}`);
    if (!row) throw new Error('VECTOR_MIGRATION_REQUIRED');
    return row;
  }
  async targets(
    manager: EntityManager = this.source.manager,
  ): Promise<VectorCollection[]> {
    const route = await this.current(manager);
    if (!route) return [];
    return manager.query(
      `SELECT * FROM kh_vector_collection WHERE name=$1 OR state='building' ORDER BY name`,
      [route.name],
    );
  }
  async snapshots(ids?: string[]): Promise<
    Array<{
      documentId: string;
      version: number;
      contentId: string;
      generation: string;
    }>
  > {
    if (ids?.length === 0) return [];
    return this.source.query(
      `SELECT d.id AS "documentId",d.version,d.content_id AS "contentId",h.generation
      FROM kh_index_head h JOIN kh_document d ON d.id=h.document_id AND d.version=h.version
      WHERE h.pipeline='rag' AND NOT h.deleted AND h.generation IS NOT NULL AND d.status='PUBLISHED'
      ${ids ? 'AND d.id=ANY($1::uuid[])' : ''} ORDER BY d.id`,
      ids ? [ids] : [],
    );
  }
}
