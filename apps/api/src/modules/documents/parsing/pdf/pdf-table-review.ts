import {
  DocumentBlock,
  SourceSection,
} from '../../../ingestion/document-structure';
import { markdownBlocks } from '../../../ingestion/markdown-blocks';
import { ParseQuality } from '../file-parser.types';
import {
  PDF_DETACHED_ROW_REVIEW,
  pdfDetachedRowCorrections,
} from './pdf-detached-row';
import { alignedOcrGrid } from './aligned-ocr-grid';
import {
  canonicalPdfTableText,
  pdfContinuationSuffix,
  pdfTableGrid,
  renderPdfTable,
} from './pdf-table-normalizer';

export interface PdfTableReviewInput {
  markdown: string;
  sections?: SourceSection[];
  parseStrategy?: string;
  quality?: ParseQuality;
}

export interface PdfTableCorrection {
  id: string;
  kind: 'merged-title' | 'split-row';
  pages: number[];
  before: string[][];
  after: string[];
  replacements: Array<{
    start: number;
    end: number;
    text: string;
    continuation?: { row: number; page: number };
  }>;
}

const isCaption = /^(?:Table\s+\d+[.:]?\s+|表\s*\d+[.:、]?)/iu;

function adjacentCaption(blocks: DocumentBlock[], index: number) {
  const block = blocks[index];
  const previous = blocks[index - 1];
  if (
    previous?.source?.page === block.source?.page &&
    previous &&
    ['paragraph', 'heading'].includes(previous.kind) &&
    isCaption.test(previous.text)
  )
    return canonicalPdfTableText(previous.text);
  return '';
}

function splitRow(
  blocks: DocumentBlock[],
  indexes: Map<number, number[]>,
  index: number,
  page: number,
): PdfTableCorrection | undefined {
  const beforeIndexes = indexes.get(page - 1);
  if (beforeIndexes?.length !== 1 || indexes.get(page)?.length !== 1) return;
  const leftIndex = beforeIndexes[0];
  const left = blocks[leftIndex];
  const right = blocks[index];
  if (leftIndex >= index || !left.table || left.source?.tableHeaderPage)
    return;
  const rightCaption = adjacentCaption(blocks, index);
  if (
    !pdfContinuationSuffix.test(rightCaption) ||
    rightCaption.replace(pdfContinuationSuffix, '').trim() !==
      adjacentCaption(blocks, leftIndex)
  )
    return;
  const first = pdfTableGrid(left.text);
  const next = right.table
    ? pdfTableGrid(right.text)
    : alignedOcrGrid(right.text, { reviewLeadingFragment: true });
  if (
    !first ||
    first === 'explicit-spans' ||
    !next ||
    next === 'explicit-spans'
  )
    return;
  if (first.caption || next.caption || next.rows.length < 3) return;
  const [header, fragment, ...remaining] = next.rows;
  const earlierHeader = first.rows[0];
  const base = first.rows.at(-1)!;
  if (
    !base[0] ||
    fragment[0] ||
    !fragment.some(Boolean) ||
    remaining.some((row) => !row[0]) ||
    earlierHeader.length !== header.length ||
    header.some(
      (value, column) =>
        !value ||
        canonicalPdfTableText(value) !==
          canonicalPdfTableText(earlierHeader[column]),
    )
  )
    return;

  const joined = base.map((value, column) =>
    [value, fragment[column]].filter(Boolean).join(' '),
  );
  return {
    id: `split-row-${left.start}-${right.start}`,
    kind: 'split-row',
    pages: [page - 1, page],
    before: [base, fragment],
    after: joined,
    replacements: [
      {
        start: left.start,
        end: left.end,
        text: renderPdfTable([...first.rows.slice(0, -1), joined]),
        continuation: { row: first.rows.length, page },
      },
      {
        start: right.start,
        end: right.end,
        text: renderPdfTable([header, ...remaining]),
      },
    ],
  };
}

/** Suggestions use only preserved PDF sections. Adoption requires a reviewer to confirm each one. */
export function pdfTableCorrections(
  input: PdfTableReviewInput,
): PdfTableCorrection[] {
  if (
    !input.parseStrategy?.startsWith('mineru-v4-adapter-v2:') ||
    !/:pdf-tables-v\d+$/.test(input.parseStrategy) ||
    !input.sections?.length ||
    input.quality?.status !== 'needs_review'
  )
    return [];
  const issues = new Map<number, Set<string>>();
  for (const { code, page } of input.quality.issues) {
    if (!page) continue;
    if (!issues.has(page)) issues.set(page, new Set());
    issues.get(page)!.add(code);
  }
  const blocks = markdownBlocks(input.markdown, input.sections);
  const indexes = new Map<number, number[]>();
  for (const [index, block] of blocks.entries()) {
    const page = block.source?.page;
    if (!page || (block.kind !== 'table' && block.kind !== 'code')) continue;
    if (!indexes.has(page)) indexes.set(page, []);
    indexes.get(page)!.push(index);
  }
  const corrections = [...issues.values()].some((codes) =>
    codes.has(PDF_DETACHED_ROW_REVIEW),
  )
    ? pdfDetachedRowCorrections(blocks).filter(({ pages }) =>
        issues.get(pages[1])?.has(PDF_DETACHED_ROW_REVIEW),
      )
    : [];
  for (const [page, pageIndexes] of indexes) {
    const codes = issues.get(page);
    if (!codes) continue;
    for (const index of pageIndexes) {
      const block = blocks[index];
      if (
        codes.has('PDF_TABLE_ALIGNED_TEXT_REVIEW') &&
        block.table?.caption &&
        !block.source?.tableHeaderPage
      ) {
        const grid = pdfTableGrid(block.text);
        if (grid && grid !== 'explicit-spans' && grid.caption) {
          corrections.push({
            id: `merged-title-${block.start}`,
            kind: 'merged-title',
            pages: [page],
            before: [[grid.caption]],
            after: [grid.caption],
            replacements: [
              {
                start: block.start,
                end: block.end,
                text: renderPdfTable(grid.rows, undefined, grid.caption),
              },
            ],
          });
        }
      }
      if (
        codes.has('PDF_TABLE_SPLIT_ROW_REVIEW') ||
        codes.has('PDF_TABLE_STRUCTURE_REVIEW')
      ) {
        const correction = splitRow(blocks, indexes, index, page);
        if (correction) corrections.push(correction);
      }
    }
  }
  return corrections;
}
