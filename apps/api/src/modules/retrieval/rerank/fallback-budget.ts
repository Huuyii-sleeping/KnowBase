import { RerankedCandidate } from './rerank.service';
import { RerankableCandidate, RerankOptions } from './rerank.types';

export function selectFallbackBudget<T extends RerankableCandidate>(
  admission: T[],
  options: RerankOptions,
): RerankedCandidate<T>[] {
  const selected: T[] = [];
  const counts = new Map<string, number>();
  let characters = 0;
  for (const item of admission) {
    if (selected.length >= options.topK) break;
    if (
      // Structured tables and their conditions may occupy three source chunks.
      (counts.get(item.documentId) ?? 0) >= (options.maxChunksPerDocument ?? 3)
    )
      continue;
    const size = item.content?.length ?? 0;
    if (
      size > 0 &&
      characters + size > (options.maxContextCharacters ?? 6000) &&
      selected.length > 0
    )
      continue;
    selected.push(item);
    counts.set(item.documentId, (counts.get(item.documentId) ?? 0) + 1);
    characters += size;
  }
  return selected.map((item, index) => ({
    ...item,
    // An ordinal consumer score, not a probability or a model logit.
    rerankScore: (selected.length - index) / (selected.length + 1),
  }));
}
