import { DocumentBlock } from '../../../ingestion/document-structure';
import {
  canonicalPdfTableText,
  pdfTableGrid,
  renderPdfTable,
} from './pdf-table-normalizer';
import type { PdfTableCorrection } from './pdf-table-review';

export const PDF_DETACHED_ROW_REVIEW = 'PDF_TABLE_DETACHED_ROW_REVIEW';

type Box = [number, number, number, number];
function box(block: DocumentBlock): Box | undefined {
  const value = block.source?.bbox;
  if (
    !value ||
    value.length !== 4 ||
    value.some((n) => !Number.isFinite(n) || n < 0 || n > 1)
  )
    return;
  if (value[0] >= value[2] || value[1] >= value[3]) return;
  return value as Box;
}

function detachedRow(
  left: DocumentBlock,
  right: DocumentBlock,
  fragments: DocumentBlock[],
): PdfTableCorrection | undefined {
  const a = box(left);
  const b = box(right);
  if (
    !a ||
    !b ||
    a[3] < 0.72 ||
    b[1] > 0.32 ||
    Math.abs(a[0] - b[0]) > 0.035 ||
    Math.abs(a[2] - b[2]) > 0.035
  )
    return;
  if (
    left.source?.tableHeaderPage ||
    right.source?.tableHeaderPage ||
    left.table?.format !== 'markdown' ||
    right.table?.format !== 'markdown'
  )
    return;
  const earlier = pdfTableGrid(left.text);
  const next = pdfTableGrid(right.text);
  if (
    !earlier ||
    earlier === 'explicit-spans' ||
    !next ||
    next === 'explicit-spans'
  )
    return;
  const [oldHeader] = earlier.rows;
  const [header, tail, ...remaining] = next.rows;
  if (
    header.length < 2 ||
    header.length !== oldHeader.length ||
    fragments.length !== header.length ||
    !remaining.length ||
    tail[0] ||
    !tail.some(Boolean) ||
    remaining.some((row) => !row[0]) ||
    header.some(
      (cell, i) =>
        !cell ||
        canonicalPdfTableText(cell) !== canonicalPdfTableText(oldHeader[i]),
    )
  )
    return;

  const row = fragments
    .flatMap((block) => {
      const bounds = box(block);
      return bounds &&
        block.kind === 'paragraph' &&
        /^[^\n[\]<>|]{1,160}$/u.test(block.text)
        ? [{ block, bounds }]
        : [];
    })
    .sort((first, second) => first.bounds[0] - second.bounds[0]);

  // OCR emitted one text block per column on a shared baseline just below the table.
  const baseline = row[0]?.bounds[3];
  if (
    row.length !== fragments.length ||
    row.some(
      ({ bounds }, index) =>
        bounds[1] < a[3] - 0.005 ||
        bounds[1] - a[3] > 0.055 ||
        bounds[0] < a[0] - 0.01 ||
        bounds[2] > a[2] + 0.01 ||
        Math.abs(bounds[3] - baseline) > 0.012 ||
        (index > 0 && bounds[0] - row[index - 1].bounds[2] < 0.025),
    )
  )
    return;

  const head = row.map(({ block }) => block.text);
  if (head[0].length > 32 || !/\d/u.test(head[0])) return;
  const merged = head.map((value, column) =>
    [value, tail[column]].filter(Boolean).join(' '),
  );
  const page = right.source!.page!;
  return {
    id: 'split-row-' + left.start + '-' + right.start,
    kind: 'split-row',
    pages: [page - 1, page],
    before: [head, tail],
    after: merged,
    replacements: [
      {
        start: left.start,
        end: left.end,
        text: renderPdfTable([...earlier.rows, merged]),
        continuation: { row: earlier.rows.length + 1, page },
      },
      ...fragments.map(({ start, end }) => ({ start, end, text: '' })),
      {
        start: right.start,
        end: right.end,
        text: renderPdfTable([header, ...remaining]),
      },
    ],
  };
}

/** Layout can identify a candidate for review. A reviewer confirms the actual row association. */
export function pdfDetachedRowCorrections(
  blocks: DocumentBlock[],
): PdfTableCorrection[] {
  const pageBlocks = new Map<number, DocumentBlock[]>();
  for (const block of blocks) {
    const page = block.source?.page;
    if (
      !page ||
      block.source?.pdfFooter ||
      /^!\[[^\]]*\]\([^\n]+\)$/u.test(block.text)
    )
      continue;
    if (!pageBlocks.has(page)) pageBlocks.set(page, []);
    pageBlocks.get(page)!.push(block);
  }
  const output: PdfTableCorrection[] = [];
  for (const [page, right] of pageBlocks) {
    if (!right[0]?.table || right.filter((block) => block.table).length !== 1)
      continue;
    const left = pageBlocks.get(page - 1) ?? [];
    const tables = left.filter((block) => block.table);
    if (tables.length !== 1 || tables[0].start >= right[0].start) continue;
    const candidate = detachedRow(
      tables[0],
      right[0],
      left.slice(left.indexOf(tables[0]) + 1),
    );
    if (candidate) output.push(candidate);
  }
  return output;
}
