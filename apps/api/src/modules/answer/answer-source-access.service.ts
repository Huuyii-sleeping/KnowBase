import { Injectable } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { HybridSearchItem } from '../search/hybrid-search.service';
import { AnswerExecution } from './answer-execution';
import { AnswerFailure } from './answer-failure';
import {
  AnswerSourceAccessStore,
  AnswerSourceRevision,
} from './answer-source-access.store';

const SOURCE_CHECK_INTERVAL_MS = 250;

export interface AnswerSourceLease {
  close(): void;
  publish(send: () => void): Promise<void>;
}

function safeFailure(error: unknown): AnswerFailure {
  return error instanceof AnswerFailure
    ? error
    : new AnswerFailure(
        'ANSWER_ACCESS_UNAVAILABLE',
        'Answer source access check failed',
      );
}

function sourceRevisions(items: HybridSearchItem[]): AnswerSourceRevision[] {
  const revisions = new Map<string, number>();
  for (const item of items) {
    const sources = item.sourceRevisions ?? [
      { documentId: item.documentId, version: item.documentVersion! },
    ];
    if (
      !sources.length ||
      !sources.some((source) => source.documentId === item.documentId)
    )
      throw new AnswerFailure(
        'ANSWER_SOURCE_CHANGED',
        'Answer source identity is missing',
      );
    for (const source of sources) {
      if (
        !source.documentId ||
        !Number.isSafeInteger(source.version) ||
        source.version <= 0 ||
        (revisions.has(source.documentId) &&
          revisions.get(source.documentId) !== source.version)
      )
        throw new AnswerFailure(
          'ANSWER_SOURCE_CHANGED',
          'Answer source revision is missing or inconsistent',
        );
      revisions.set(source.documentId, source.version);
    }
  }
  return [...revisions]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([documentId, version]) => ({ documentId, version }));
}

@Injectable()
export class AnswerSourceAccessService {
  constructor(private readonly store: AnswerSourceAccessStore) {}

  async watch(
    items: HybridSearchItem[],
    user: AuthUser | undefined,
    execution: AnswerExecution,
  ): Promise<AnswerSourceLease> {
    const revisions = sourceRevisions(items);
    const check = () => {
      if (execution.signal.aborted) throw execution.signal.reason;
    };
    try {
      await this.store.validate(revisions, user);
    } catch (error) {
      throw safeFailure(error);
    }
    check();
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = () => {
      closed = true;
      clearTimeout(timer);
      execution.signal.removeEventListener('abort', close);
    };
    const poll = async () => {
      if (closed) return;
      try {
        await this.store.validate(revisions, user);
      } catch (error) {
        if (!closed) execution.cancel(safeFailure(error));
      }
      if (!closed)
        timer = setTimeout(() => void poll(), SOURCE_CHECK_INTERVAL_MS);
    };
    execution.signal.addEventListener('abort', close, { once: true });
    if (revisions.length)
      timer = setTimeout(() => void poll(), SOURCE_CHECK_INTERVAL_MS);
    return {
      close,
      publish: async (send) => {
        // An outstanding poll must not abort a response already published.
        close();
        check();
        try {
          await this.store.publish(revisions, user, () => {
            check();
            send();
          });
        } catch (error) {
          throw safeFailure(error);
        }
      },
    };
  }
}
