import { Document, DocumentInterface } from '@langchain/core/documents';
import { z } from 'zod';
import { HybridSearchItem } from '../hybrid-search.service';

const version = z.number().int().positive();
const identity = z.string().min(1);
const reference = z
  .object({
    version,
    contentId: identity,
    generation: identity,
    chunkIndex: z.number().int().nonnegative(),
  })
  .strict();
const searchMetadata = z
  .object({
    schema: z.literal('knowbase.search-document.v1'),
    contentState: z.enum(['absent', 'undefined', 'string']),
    item: z
      .object({
        documentId: identity,
        documentVersion: version.optional(),
        sourceReference: reference.optional(),
        sourceRevisions: z
          .array(z.object({ documentId: identity, version }).strict())
          .optional(),
        chunkId: identity.optional(),
        chunkIndex: z.number().int().nonnegative().optional(),
        title: z.string(),
        category: z.string().nullable(),
        team: z.string().nullable(),
        tags: z.array(z.string()),
        sources: z
          .array(z.enum(['keyword', 'semantic', 'graph']))
          .min(1),
        score: z.number().finite(),
        keywordScore: z.number().finite().nullable(),
        semanticScore: z.number().finite().nullable(),
        rerankScore: z.number().finite(),
      })
      .passthrough()
      .refine(
        (item) => !Object.hasOwn(item, 'content'),
        'Body belongs in pageContent',
      ),
  })
  .strict();

// A versioned envelope identifies our mapping schema, not authorization.
// Conversion preserves provenance; source access checks remain authoritative.
export function toSearchDocument(item: HybridSearchItem): Document {
  const cloned = structuredClone(item);
  const { content, ...metadata } = cloned;
  if (content !== undefined && typeof content !== 'string')
    throw new Error('Invalid search document content');
  const contentState = !Object.hasOwn(cloned, 'content')
    ? 'absent'
    : content === undefined
      ? 'undefined'
      : 'string';
  const fields = {
    schema: 'knowbase.search-document.v1',
    contentState,
    item: metadata,
  };
  searchMetadata.parse(fields);
  return new Document({
    id: item.chunkId ?? item.documentId,
    pageContent: content ?? '',
    metadata: fields,
  });
}

export function fromSearchDocument(
  document: DocumentInterface,
): HybridSearchItem {
  const { item, contentState } = searchMetadata.parse(
    document.metadata,
  );
  if (
    typeof document.pageContent !== 'string' ||
    document.id !== (item.chunkId ?? item.documentId) ||
    (contentState !== 'string' && document.pageContent !== '')
  )
    throw new Error('Search document identity or content mismatch');
  if (
    item.sourceReference &&
    ((item.documentVersion !== undefined &&
      item.documentVersion !== item.sourceReference.version) ||
      (item.chunkIndex !== undefined &&
        item.chunkIndex !== item.sourceReference.chunkIndex))
  )
    throw new Error('Search document source version mismatch');
  const cloned = structuredClone(item);
  return {
    ...cloned,
    ...(contentState === 'string'
      ? { content: document.pageContent }
      : contentState === 'undefined'
        ? { content: undefined }
        : {}),
  };
}
