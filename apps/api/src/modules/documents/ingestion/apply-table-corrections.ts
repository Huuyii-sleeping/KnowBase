import { BadRequestException } from '@nestjs/common';
import { SourceSection } from '../../ingestion/document-structure';
import { EvidenceUnit } from '../evidence/evidence.types';
import {
  PdfTableCorrection,
  PdfTableReviewInput,
  pdfTableCorrections,
} from '../parsing/pdf/pdf-table-review';

export function applyTableCorrections(
  input: PdfTableReviewInput,
  ids: string[],
) {
  const offered = new Map(
    pdfTableCorrections(input).map((item) => [item.id, item]),
  );
  const replacements = ids
    .flatMap((id) => {
      const item = offered.get(id);
      if (!item)
        throw new BadRequestException(
          'Unknown table correction for this draft',
        );
      return item.replacements;
    })
    .sort((a, b) => a.start - b.start);

  let markdown = '';
  let cursor = 0;
  let delta = 0;
  let replacementIndex = 0;
  const changedSections = new Map<number, SourceSection>();
  const sections = (input.sections ?? []).map((section) => {
    const start = section.start + delta;
    let source = section.source;
    let replacement: PdfTableCorrection['replacements'][number] | undefined;
    while (
      (replacement = replacements[replacementIndex]) &&
      replacement.start < section.end
    ) {
      if (
        replacement.start < Math.max(cursor, section.start) ||
        replacement.end > section.end
      )
        throw new BadRequestException(
          'Select table corrections that affect different tables',
        );
      markdown +=
        input.markdown.slice(cursor, replacement.start) + replacement.text;
      delta +=
        replacement.text.length - (replacement.end - replacement.start);
      cursor = replacement.end;
      replacementIndex++;
      if (replacement.continuation)
        source = { ...source, tableContinuation: replacement.continuation };
    }
    const rebased = { start, end: section.end + delta, source };
    changedSections.set(section.start, rebased);
    return rebased;
  });
  if (replacementIndex !== replacements.length)
    throw new BadRequestException(
      'Missing source section for table correction',
    );
  markdown += input.markdown.slice(cursor);

  return {
    markdown,
    sections,
    updateEvidence(units: EvidenceUnit[]): EvidenceUnit[] {
      return units.map((unit) => {
        const offset = unit.data.markdownStart;
        const section =
          typeof offset === 'number'
            ? changedSections.get(offset)
            : undefined;
        if (!section) return unit;
        return {
          ...unit,
          data: {
            ...unit.data,
            markdownStart: section.start,
            markdownEnd: section.end,
          },
        };
      });
    },
  };
}
