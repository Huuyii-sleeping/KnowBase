import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuthUser } from '../auth/auth.types';
import { DocumentAccessService } from '../authorization/document-access.service';
import {
  Document,
  DocumentStatus,
} from '../documents/entities/document.entity';
import { User } from '../users/entities/user.entity';
import { AnswerFailure } from './answer-failure';

export interface AnswerSourceRevision {
  documentId: string;
  version: number;
}

@Injectable()
export class AnswerSourceAccessStore {
  constructor(
    private readonly source: DataSource,
    private readonly access: DocumentAccessService,
  ) {}

  async validate(
    revisions: AnswerSourceRevision[],
    user?: AuthUser,
  ): Promise<void> {
    if (!revisions.length) return;
    await this.check(this.source.manager, revisions, user, false);
  }

  async publish(
    revisions: AnswerSourceRevision[],
    user: AuthUser | undefined,
    send: () => void,
  ): Promise<void> {
    if (!revisions.length) {
      send();
      return;
    }
    await this.source.transaction(async (manager) => {
      // Never hold locks while generating or waiting for network delivery.
      // Document revision/deletion already take FOR UPDATE on these same rows.
      await manager.query("SET LOCAL lock_timeout = '1000ms'");
      await manager.query("SET LOCAL statement_timeout = '1500ms'");
      await this.check(manager, revisions, user, true);
      send();
    });
  }

  private async check(
    manager: EntityManager,
    revisions: AnswerSourceRevision[],
    user: AuthUser | undefined,
    lock: boolean,
  ): Promise<void> {
    const changed = () =>
      new AnswerFailure(
        'ANSWER_SOURCE_CHANGED',
        'Answer sources are no longer available',
      );
    if (!user) throw changed();
    const currentUser = await manager.findOne(User, {
      where: { id: user.id },
      ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
    });
    if (!currentUser?.active) throw changed();
    const documents = await manager.find(Document, {
      where: { id: In(revisions.map((item) => item.documentId)) },
      order: { id: 'ASC' },
      ...(lock ? { lock: { mode: 'pessimistic_read' as const } } : {}),
    });
    const byId = new Map(documents.map((item) => [item.id, item]));
    for (const revision of revisions) {
      const document = byId.get(revision.documentId);
      if (
        !document ||
        document.status !== DocumentStatus.PUBLISHED ||
        document.version !== revision.version ||
        !this.access.canView(document, currentUser)
      )
        throw changed();
    }
  }
}
