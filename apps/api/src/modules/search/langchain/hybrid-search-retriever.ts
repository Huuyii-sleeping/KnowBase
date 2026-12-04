import { BaseRetriever } from '@langchain/core/retrievers';
import { DocumentInterface } from '@langchain/core/documents';
import { RunnableConfig } from '@langchain/core/runnables';
import { AuthUser } from '../../auth/auth.types';
import { HybridSearchService } from '../hybrid-search.service';
import { toSearchDocument } from './search-document';
import { checkAnswerDeadline } from '../../answer/answer-execution';

type Search = Pick<HybridSearchService, 'search'>;

// Construct per request: the authenticated principal and TopK never come from
// prompt text, configurable Runnable metadata, or mutable shared retriever state.
export class HybridSearchRetriever extends BaseRetriever {
  lc_namespace = ['knowbase', 'retrievers', 'hybrid'];
  private readonly user?: AuthUser;
  constructor(
    private readonly search: Search,
    private readonly topK: number,
    user?: AuthUser,
  ) {
    super({ verbose: false });
    if (!Number.isInteger(topK) || topK < 1 || topK > 20)
      throw new Error('Invalid hybrid retriever TopK');
    this.user = user ? structuredClone(user) : undefined;
  }

  override async invoke(
    query: string,
    options?: RunnableConfig,
  ): Promise<DocumentInterface[]> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    if (!query.trim() || query.length > 1000)
      throw new Error('Invalid hybrid retrieval query');
    if (!signal) return super.invoke(query, options);
    let onAbort: () => void = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    try {
      const result = await Promise.race([
        super.invoke(query, options),
        cancelled,
      ]);
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async _getRelevantDocuments(
    query: string,
  ): Promise<DocumentInterface[]> {
    checkAnswerDeadline();
    const result = await this.search.search(
      { query, topK: this.topK },
      this.user,
    );
    checkAnswerDeadline();
    return result.items.map(toSearchDocument);
  }
}
