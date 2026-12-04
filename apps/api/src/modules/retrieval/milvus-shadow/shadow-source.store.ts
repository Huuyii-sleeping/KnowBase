import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../auth/auth.types';
import type { DocumentAccessService } from '../../authorization/document-access.service';
import {
  Document,
  DocumentStatus,
} from '../../documents/entities/document.entity';
import { User } from '../../users/entities/user.entity';
import { isUuid, ShadowSnapshot, snapshotKey } from './shadow-contract';

/** Current permissions and official head only; never writes production state. */
export class ShadowSourceStore {
  constructor(
    private readonly source: DataSource,
    private readonly access: DocumentAccessService,
  ) {}
  async visible(user: AuthUser, ids: string[]): Promise<ShadowSnapshot[]> {
    if (!ids.length) return [];
    if (
      ids.length > 1000 ||
      new Set(ids).size !== ids.length ||
      !ids.every(isUuid) ||
      !isUuid(user.id)
    )
      throw new Error('Invalid shadow document scope');
    const currentUser = await this.source
      .getRepository(User)
      .findOneBy({ id: user.id });
    if (!currentUser?.active) return [];
    const documents = await this.source.getRepository(Document).findByIds(ids);
    const heads: Array<{
      document_id: string;
      version: number;
      generation: string;
    }> = await this.source.query(
      `SELECT h.document_id,h.version,h.generation FROM kh_index_head h
       JOIN kh_document d ON d.id=h.document_id AND d.version=h.version
       WHERE h.pipeline='rag' AND NOT h.deleted AND h.generation IS NOT NULL
       AND d.status='PUBLISHED' AND d.id=ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(documents.map((document) => [document.id, document]));
    return heads.flatMap((head) => {
      const document = byId.get(head.document_id);
      return document &&
        document.status === DocumentStatus.PUBLISHED &&
        document.version === head.version &&
        this.access.canView(document, currentUser)
        ? [
            {
              documentId: document.id,
              version: document.version,
              contentId: document.contentId,
              generation: head.generation,
            },
          ]
        : [];
    });
  }
  async current(
    user: AuthUser,
    snapshots: ShadowSnapshot[],
  ): Promise<ShadowSnapshot[]> {
    const visible = new Set(
      (
        await this.visible(user, [
          ...new Set(snapshots.map((row) => row.documentId)),
        ])
      ).map(snapshotKey),
    );
    return snapshots.filter((snapshot) => visible.has(snapshotKey(snapshot)));
  }
}
