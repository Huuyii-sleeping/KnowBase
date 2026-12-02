import type { SourceReference } from './api';

export function sourceHref(
  id: string,
  version?: number,
  reference?: SourceReference,
): string {
  const documentId = encodeURIComponent(id);
  if (!reference && !version) return `/documents/${documentId}`;
  const query = new URLSearchParams({
    version: String(reference?.version ?? version),
  });
  if (reference) {
    query.set('contentId', reference.contentId);
    query.set('generation', reference.generation);
    query.set('chunkIndex', String(reference.chunkIndex));
  }
  return `/sources/${documentId}?${query}`;
}
