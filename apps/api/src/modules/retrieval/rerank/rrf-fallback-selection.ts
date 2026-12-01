import { RerankedCandidate } from './rerank.service';
import { RerankableCandidate, RerankOptions } from './rerank.types';

import { selectFallbackBudget } from './fallback-budget';

// Local fallback only. Normal BGE membership and its rule anchors stay separate.
export function rankRrfFallback<T extends RerankableCandidate>(
  candidates: T[],
  baseline: RerankedCandidate<T>[],
  options: RerankOptions,
): T[] | null {
  const ids = candidates.map((item) => item.chunkId);
  if (
    !Number.isInteger(options.topK) ||
    options.topK < 0 ||
    ids.some((id) => !id) ||
    new Set(ids).size !== ids.length ||
    baseline.some((item) => !ids.includes(item.chunkId))
  )
    return null;

  const scores = new Map(candidates.map((item) => [item.chunkId, 0]));
  let contributions = 0;
  for (const route of ['keyword', 'semantic'] as const) {
    const field = route === 'keyword' ? 'keywordScore' : 'semanticScore';
    const ranked = candidates
      .filter(
        (item) => item.sources.includes(route) && Number.isFinite(item[field]),
      )
      .sort((a, b) => b[field]! - a[field]!);
    ranked.forEach((item, index) => {
      scores.set(
        item.chunkId,
        scores.get(item.chunkId)! + 1 / (60 + index + 1),
      );
      contributions++;
    });
  }
  if (!contributions) return null;

  const anchors = baseline.slice(0, Math.min(2, options.topK));
  const anchorIds = new Set(anchors.map((item) => item.chunkId));
  const byId = new Map(candidates.map((item) => [item.chunkId, item]));
  return [
    ...anchors.map((item) => byId.get(item.chunkId)!),
    ...candidates
      .filter((item) => !anchorIds.has(item.chunkId))
      .sort((a, b) => scores.get(b.chunkId)! - scores.get(a.chunkId)!),
  ];
}

export function selectRrfFallback<T extends RerankableCandidate>(
  candidates: T[],
  baseline: RerankedCandidate<T>[],
  options: RerankOptions,
): { items: RerankedCandidate<T>[]; applied: boolean } {
  const admission = rankRrfFallback(candidates, baseline, options);
  return admission
    ? { items: selectFallbackBudget(admission, options), applied: true }
    : { items: baseline, applied: false };
}
