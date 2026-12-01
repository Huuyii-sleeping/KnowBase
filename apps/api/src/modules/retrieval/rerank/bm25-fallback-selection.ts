import { RerankedCandidate } from './rerank.service';
import { RerankableCandidate, RerankOptions } from './rerank.types';
import { rankRrfFallback } from './rrf-fallback-selection';
import { selectFallbackBudget } from './fallback-budget';
import { scoreLocalBm25 } from './local-bm25';

export function selectBm25Fallback<T extends RerankableCandidate>(
  query: string,
  candidates: T[],
  baseline: RerankedCandidate<T>[],
  options: RerankOptions,
): {
  items: RerankedCandidate<T>[];
  strategy?: 'rule_anchors_bm25' | 'rule_anchors_rrf';
} {
  const admission = rankRrfFallback(candidates, baseline, options);
  if (!admission) return { items: baseline };
  const anchorCount = Math.min(2, options.topK, baseline.length);
  const scores = scoreLocalBm25(query, candidates);
  // Stable ties retain the full RRF order, never the already truncated TopK.
  const remaining = admission
    .slice(anchorCount)
    .sort((a, b) => scores.get(b.chunkId)! - scores.get(a.chunkId)!);
  const lexical = remaining.length > 0 && scores.get(remaining[0].chunkId)! > 0;
  return {
    items: selectFallbackBudget(
      lexical ? [...admission.slice(0, anchorCount), ...remaining] : admission,
      options,
    ),
    strategy: lexical ? 'rule_anchors_bm25' : 'rule_anchors_rrf',
  };
}
