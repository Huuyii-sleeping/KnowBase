import { observeAsyncStage } from '../observability/answer-telemetry';
import { Injectable, Logger } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { KnowledgeGraphQueryService } from '../graph/knowledge-graph-query.service';
import { SearchGraphDto } from '../graph/dto/search-graph.dto';
import {
  HybridSearchItem,
  HybridSearchService,
} from '../search/hybrid-search.service';
import { GraphIntentService } from './graph-intent.service';
import { HybridSearchRetriever } from '../search/langchain/hybrid-search-retriever';
import { fromSearchDocument } from '../search/langchain/search-document';
import { currentAnswerExecution } from './answer-execution';

export interface AnswerRetrievalResult {
  items: HybridSearchItem[];
  graphUsed: boolean;
}

@Injectable()
export class AnswerRetrievalService {
  private readonly logger = new Logger(AnswerRetrievalService.name);

  constructor(
    private readonly hybridSearch: HybridSearchService,
    private readonly graphQuery: KnowledgeGraphQueryService,
    private readonly graphIntent: GraphIntentService,
  ) {}

  async retrieve(
    question: string,
    topK: number,
    user?: AuthUser,
  ): Promise<AnswerRetrievalResult> {
    const documents = await new HybridSearchRetriever(
      this.hybridSearch,
      topK,
      user,
    ).invoke(question, { signal: currentAnswerExecution()?.signal });
    const hybrid = { items: documents.map(fromSearchDocument) };
    if (!this.graphIntent.shouldUseGraph(question) || !user) {
      return { items: hybrid.items, graphUsed: false };
    }

    try {
      const terms = this.graphIntent.extractTerms(question);
      const graphResults = await observeAsyncStage('graph.retrieval', () =>
        Promise.all(
          terms.map((term) =>
            this.graphQuery.search(
              {
                query: term,
                maxHops: 3,
                limit: Math.min(topK, 10),
              } satisfies SearchGraphDto,
              user,
            ),
          ),
        ),
      );
      const graphItems = this.uniqueGraphItems(
        graphResults.flatMap((graph) =>
          graph.items.map((item) => this.toSearchItem(item)),
        ),
      ).filter((item) => this.supportsQuestionTerms(item, terms));
      // Graph paths supplement documents. An empty graph says nothing about
      // whether the already authorized document evidence supports the question.
      return {
        items: [...hybrid.items, ...graphItems],
        graphUsed: graphItems.length > 0,
      };
    } catch {
      this.logger.warn(
        'Knowledge graph retrieval failed; using hybrid results',
      );
      return { items: hybrid.items, graphUsed: false };
    }
  }

  private uniqueGraphItems(items: HybridSearchItem[]): HybridSearchItem[] {
    const seen = new Set<string>();
    return items.filter((item) => {
      const key = `${item.chunkId ?? ''}:${item.content ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private supportsQuestionTerms(
    item: HybridSearchItem,
    terms: string[],
  ): boolean {
    if (terms.length < 2) return true;
    const content = `${item.title} ${item.content ?? ''}`.toLocaleLowerCase();
    return terms.filter((term) => content.includes(term)).length >= 2;
  }

  private toSearchItem(path: {
    seed: { name: string; type: string };
    entities: Array<{ name: string; type: string }>;
    relations: Array<{
      documentId: string;
      chunkId: string;
      type: string;
      documentVersion: number;
    }>;
  }): HybridSearchItem {
    const firstRelation = path.relations[0];
    const entityPath = path.entities
      .map((entity) => `${entity.name}（${entity.type}）`)
      .join(' -> ');
    const relationSummary = path.relations
      .map((relation) => relation.type)
      .filter(Boolean)
      .join('、');

    return {
      documentId: firstRelation.documentId,
      chunkId: firstRelation.chunkId,
      documentVersion: firstRelation.documentVersion,
      sourceRevisions: path.relations.map((relation) => ({
        documentId: relation.documentId,
        version: relation.documentVersion,
      })),
      title: `知识图谱路径：${path.seed.name}`,
      content: `实体路径：${entityPath}\n关系：${relationSummary || '相关'}`,
      category: null,
      team: null,
      tags: ['knowledge-graph'],
      score: 1,
      keywordScore: 1,
      semanticScore: null,
      sources: ['graph'],
      rerankScore: 1,
    };
  }
}
