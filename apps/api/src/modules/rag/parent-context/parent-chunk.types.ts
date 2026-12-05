import { z } from 'zod';
import type { ParentSection } from '../../pipeline/chunk/parent-sections';

export const parentSectionSchema = z
  .object({
    schema: z.literal('parent-section-v1'),
    id: z.string().regex(/^[a-f0-9]{64}$/),
    headingPath: z.array(z.string()),
    firstChunk: z.number().int().nonnegative(),
    lastChunk: z.number().int().nonnegative(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .strict()
  .refine((p) => p.lastChunk >= p.firstChunk && p.end > p.start);

export interface ParentChunk {
  id: string;
  documentId: string;
  version: number;
  generation: string;
  chunkIndex: number;
  content: string;
  parent: ParentSection;
}

export function parentChunkIndexes(
  parent: ParentSection,
  anchor: number,
): number[] {
  if (
    !Number.isSafeInteger(anchor) ||
    anchor < parent.firstChunk ||
    anchor > parent.lastChunk
  )
    throw new Error('Invalid parent context request');
  // Oversized sections keep child-only evidence to bound reads and context growth.
  if (parent.lastChunk - parent.firstChunk >= 10) return [];
  const first = parent.firstChunk;
  const last = parent.lastChunk;
  return Array.from({ length: last - first + 1 }, (_, i) => first + i)
    .filter((index) => index !== anchor)
    .sort(
      (a, b) => Math.abs(a - anchor) - Math.abs(b - anchor) || b - a,
    );
}
