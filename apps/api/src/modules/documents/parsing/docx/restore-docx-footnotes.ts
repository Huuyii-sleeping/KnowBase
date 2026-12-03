import { DocumentBlock } from '../../../ingestion/document-structure';
import { markdownBlocks } from '../../../ingestion/markdown-blocks';
import { EvidenceUnit } from '../../evidence/evidence.types';
import { ParsedDocument, ParseQuality } from '../file-parser.types';
import { canonicalNoteText, readDocxFootnotes } from './read-docx-footnotes';

const plainMarkdown = (text: string) =>
  text.replace(/[\\`*_{}\[\]<>&!|~$]/g, '\\$&');

/** Use the original reference ID and only attach notes to a unique matching body paragraph. */
export async function restoreDocxFootnotes(
  result: ParsedDocument,
  bytes: Buffer,
) {
  const issues: ParseQuality['issues'] = [];
  const refs = await readDocxFootnotes(bytes).catch(() => {
    issues.push({
      code: 'DOCX_FOOTNOTES_READ_REVIEW',
      message: 'The original Word footnote structure could not be verified.',
    });
    return [];
  });
  if (refs.length) {
    const blocks = (
      result.blocks ?? markdownBlocks(result.markdown, result.sections)
    ).filter((block) => block.kind === 'paragraph');
    const additions = new Map<number, string[]>();
    const evidence: EvidenceUnit[] = [];
    for (const [index, ref] of refs.entries()) {
      const id = 'docx-footnote-' + (index + 1);
      const matches =
        ref.anchor && ref.anchorUnique
          ? blocks.filter(
              (block) => canonicalNoteText(block.text) === ref.anchor,
            )
          : [];
      const block = matches.length === 1 ? matches[0] : undefined;
      if (!ref.text || !block)
        issues.push({
          code: ref.text
            ? 'DOCX_FOOTNOTE_ANCHOR_REVIEW'
            : 'DOCX_FOOTNOTE_BODY_REVIEW',
          evidenceId: id,
          message: ref.text
            ? 'A Word footnote needs its reference paragraph verified against the original.'
            : 'A Word footnote reference has no readable note in the original.',
        });
      if (ref.text && block) {
        if (!additions.has(block.end)) additions.set(block.end, []);
        additions
          .get(block.end)!
          .push(
            ' (Word footnote: ' +
              plainMarkdown(canonicalNoteText(ref.text)) +
              ')',
          );
      }
      evidence.push(footnoteEvidence(id, ref, ref.text ? block : undefined));
    }
    insertFootnotes(result, additions);
    result.evidence = [...(result.evidence ?? []), ...evidence];
  }
  if (!issues.length) return;
  result.ready = false;
  result.error ||= 'Word footnotes require manual review.';
  result.warnings.push(...issues.map((issue) => issue.message));
  result.quality = {
    status: 'needs_review',
    issues: [...(result.quality?.issues ?? []), ...issues],
  };
}

function footnoteEvidence(
  id: string,
  ref: Awaited<ReturnType<typeof readDocxFootnotes>>[number],
  attached?: DocumentBlock,
): EvidenceUnit {
  return {
    schema: 'evidence-v1',
    id,
    kind: 'footnote',
    source: attached?.source ?? {},
    objectKeys: [],
    text: ref.text ?? '',
    producer: 'docx-footnotes-v1',
    data: {
      referenceId: ref.id,
      originalParagraph: ref.paragraph,
      anchor: ref.anchor.slice(0, 2000),
      attachment: attached ? 'matched_paragraph' : 'needs_review',
    },
  };
}

function insertFootnotes(
  result: ParsedDocument,
  additions: Map<number, string[]>,
) {
  if (!additions.size) return;
  const edits = [...additions.entries()]
    .sort(([a], [b]) => a - b)
    .map(([offset, notes]) => ({ offset, text: notes.join('') }));
  let previous = 0;
  const parts = edits.map(({ offset, text }) => {
    const unchanged = result.markdown.slice(previous, offset);
    previous = offset;
    return unchanged + text;
  });
  result.markdown = parts.join('') + result.markdown.slice(previous);
  const shift = (offset: number) =>
    edits.reduce(
      (sum, item) => sum + (item.offset <= offset ? item.text.length : 0),
      offset,
    );

  result.sections = result.sections?.map((section) => ({
    ...section,
    start: shift(section.start),
    end: shift(section.end),
  }));
  for (const unit of result.evidence ?? []) {
    for (const key of ['markdownStart', 'markdownEnd']) {
      const offset = unit.data[key];
      if (typeof offset === 'number') unit.data[key] = shift(offset);
    }
  }
  result.blocks = markdownBlocks(result.markdown, result.sections);
}
