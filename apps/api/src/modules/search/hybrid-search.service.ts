import {
  observeAsyncStage,
  observeSyncStage,
} from '../observability/answer-telemetry';
import { Injectable } from '@nestjs/common';
import { RagQueryService } from '../rag/rag-query.service';
import { HybridRerankService } from '../retrieval/rerank/hybrid-rerank.service';
import {
  hybridCandidateCount,
  mergeChunkCandidates,
} from './hybrid-candidates';
import { HybridSearchDto } from './dto/hybrid-search.dto';
import { AuthUser } from '../auth/auth.types';

import type { SourceReference } from '../rag/source-reference';

export type HybridSearchSource = 'keyword' | 'semantic' | 'graph';

export interface HybridSearchItem {
  contextOrigin?: {
    kind: 'parent-neighbor';
    anchorChunkId: string;
    parentSectionId: string;
  };
  documentId: string;
  documentVersion?: number;
  sourceReference?: SourceReference;
  sourceRevisions?: Array<{ documentId: string; version: number }>;
  chunkId?: string;
  chunkIndex?: number;
  title: string;
  content?: string;
  category: string | null;
  team: string | null;
  tags: string[];
  score: number;
  keywordScore: number | null;
  semanticScore: number | null;
  sources: HybridSearchSource[];
  rerankScore: number;
}

export interface HybridSearchResult {
  query: string;
  topK: number;
  items: HybridSearchItem[];
}

@Injectable()
export class HybridSearchService {
  constructor(
    private readonly ragQuery: RagQueryService,
    private readonly rerank: HybridRerankService,
  ) {}

  async search(
    query: HybridSearchDto,
    user?: AuthUser,
  ): Promise<HybridSearchResult> {
    const normalizedQuery = query.query.trim();
    const input = {
      query: normalizedQuery,
      topK: hybridCandidateCount(query.topK),
    };
    const [keywordResult, semanticResult] = await Promise.all([
      observeAsyncStage('recall.keyword', () =>
        this.ragQuery.searchKeywordChunks(input, user),
      ),
      observeAsyncStage('recall.semantic', () =>
        this.ragQuery.search(input, user),
      ),
    ]);
    const candidates = observeSyncStage('recall.merge', () =>
      mergeChunkCandidates(keywordResult.items, semanticResult.items),
    );
    const reranked = await observeAsyncStage('rerank.total', () =>
      this.rerank.rerank(normalizedQuery, candidates, { topK: query.topK }),
    );

    return {
      query: normalizedQuery,
      topK: query.topK,
      items: reranked,
    };
  }
}
