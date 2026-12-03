import { Injectable, ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { EmbeddingService } from '../embedding/embedding.service';
import { VectorRouteStore } from '../../indexing/vector-route.store';
import { MilvusCatalogAdapter } from './milvus-catalog.adapter';
import { VectorMigrationService } from './vector-migration.service';
import { User } from '../../users/entities/user.entity';
import { snapshotKey } from '../../retrieval/milvus/vector-contract';
@Injectable()
export class VectorSwitchService {
  constructor(
    private readonly source: DataSource,
    private readonly embedding: EmbeddingService,
    private readonly routes: VectorRouteStore,
    private readonly migration: VectorMigrationService,
    private readonly catalog: MilvusCatalogAdapter,
  ) {}
  private async admin(userId: string): Promise<void> {
    const user = await this.source
      .getRepository(User)
      .findOneBy({ id: userId });
    if (!user?.active || user.role !== 'ADMIN')
      throw new ForbiddenException('VECTOR_ADMIN_REQUIRED');
    if (this.routes.legacy) throw new Error('VECTOR_MANAGED_MODE_REQUIRED');
  }
  async prepare(userId: string) {
    await this.admin(userId);
    const space = this.embedding.fingerprint;
    if (!space || !/^[a-f0-9]{64}$/.test(space))
      throw new Error('VECTOR_IMMUTABLE_REVISION_REQUIRED');
    return this.source.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(204816,12)');
      await manager.query(
        'SELECT id FROM kh_vector_route WHERE id=1 FOR UPDATE',
      );
      const [building] = await manager.query(
        "SELECT * FROM kh_vector_collection WHERE state='building'",
      );
      if (building) {
        if (
          building.space_id !== space ||
          building.dimensions !== this.embedding.dimensions
        )
          throw new Error('VECTOR_BUILD_ALREADY_EXISTS');
        return building;
      }
      const name = `kb_vector_${randomUUID().replaceAll('-', '')}`;
      const [row] = await manager.query(
        `INSERT INTO kh_vector_collection(name,space_id,dimensions,state) VALUES($1,$2,$3,'building') RETURNING *`,
        [name, space, this.embedding.dimensions],
      );
      await manager.query(
        "INSERT INTO kh_vector_route(id,backend,collection_name) VALUES(1,'elasticsearch',$1) ON CONFLICT DO NOTHING",
        [name],
      );
      return row;
    });
  }
  async switch(
    userId: string,
    name: string,
    backend: 'milvus' | 'elasticsearch',
  ) {
    await this.admin(userId);
    if (!['milvus', 'elasticsearch'].includes(backend))
      throw new Error('VECTOR_INVALID_BACKEND');
    return this.source.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(204816,12)');
      const [route] = await manager.query(
        'SELECT * FROM kh_vector_route WHERE id=1 FOR UPDATE',
      );
      if (!route) throw new Error('VECTOR_MIGRATION_REQUIRED');
      const target = await this.migration.target(name);
      if (
        target.space_id !== this.embedding.fingerprint ||
        target.dimensions !== this.embedding.dimensions
      )
        throw new Error('VECTOR_SPACE_MISMATCH');
      if (backend === 'elasticsearch' && name !== route.collection_name)
        throw new Error('VECTOR_ROLLBACK_CURRENT_COLLECTION_ONLY');
      const snapshots = await this.routes.snapshots();
      await this.migration.verify(target, snapshots, backend === 'milvus');
      const after = await this.routes.snapshots();
      if (
        JSON.stringify(after.map(snapshotKey)) !==
        JSON.stringify(snapshots.map(snapshotKey))
      )
        throw new Error('VECTOR_SOURCE_CHANGED_RETRY');
      if (backend === 'milvus') await this.catalog.pointAlias(target);
      await manager.query(
        "UPDATE kh_vector_collection SET state=CASE WHEN name=$1 THEN 'active' ELSE 'retired' END WHERE state='active' OR name=$1",
        [name],
      );
      await manager.query(
        'UPDATE kh_vector_route SET backend=$1,collection_name=$2,epoch=epoch+1,updated_at=clock_timestamp() WHERE id=1',
        [backend, name],
      );
      return { backend, collection: name, verifiedDocuments: snapshots.length };
    });
  }
}
