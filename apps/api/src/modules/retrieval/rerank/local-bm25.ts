import { RerankableCandidate } from './rerank.types';

export function localBm25Tokens(text: string): string[] {
  const runs = text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{Script=Han}]+|[a-z0-9]+/gu);
  return [...runs].flatMap(([run]) => {
    if (!/\p{Script=Han}/u.test(run)) return [run];
    const characters = [...run];
    return Array.from({ length: characters.length - 1 }, (_, i) =>
      characters.slice(i, i + 2).join(''),
    );
  });
}

// Pool-local scores compare existing evidence only; they are not confidence values.
export function scoreLocalBm25<T extends RerankableCandidate>(
  query: string,
  candidates: T[],
): Map<string | undefined, number> {
  const terms = [...new Set(localBm25Tokens(query))];
  const documents = candidates.map((item) =>
    localBm25Tokens(`${item.title ?? ''}\n${item.content ?? ''}`),
  );
  const average =
    documents.reduce((sum, tokens) => sum + tokens.length, 0) /
      documents.length || 1;
  const frequencies = documents.map((tokens) => {
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    return counts;
  });
  const documentFrequency = new Map(
    terms.map((term) => [
      term,
      frequencies.filter((counts) => counts.has(term)).length,
    ]),
  );
  return new Map(
    candidates.map((item, index) => [
      item.chunkId,
      terms.reduce((score, term) => {
        const frequency = frequencies[index].get(term) ?? 0;
        const count = documentFrequency.get(term)!;
        const idf = Math.log(
          1 + (candidates.length - count + 0.5) / (count + 0.5),
        );
        return (
          score +
          (idf * (frequency * 2.2)) /
            (frequency +
              1.2 * (0.25 + (0.75 * documents[index].length) / average))
        );
      }, 0),
    ]),
  );
}
