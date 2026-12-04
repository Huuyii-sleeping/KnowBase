import { createHash } from 'node:crypto';
import { StructuredChunk } from './chunk.types';
import { markdownHeadings } from './markdown-headings';

export interface ParentSection {
  schema: 'parent-section-v1';
  id: string;
  headingPath: string[];
  firstChunk: number;
  lastChunk: number;
  start: number;
  end: number;
}

// Only metadata is added: child bodies, vectors and source ranges are unchanged.
export function parentSections(
  documentId: string,
  contentId: string,
  markdown: string,
  chunks: StructuredChunk[],
): Array<ParentSection | undefined> {
  let offset = 0;
  const lines = markdown.split(/(?<=\n)/).map((line) => {
    const start = offset;
    offset += line.length;
    return start;
  });
  const headings = markdownHeadings(markdown).map(
    (h) => lines[h.line - 1],
  );
  const groups: Array<{
    key: string;
    first: number;
    last: number;
    start: number;
    end: number;
  }> = [];
  const output: Array<ParentSection | undefined> = Array(
    chunks.length,
  ).fill(undefined);
  chunks.forEach((chunk, index) => {
    if (!chunk.ranges?.length || !Array.isArray(chunk.headingPath))
      return;
    const start = Math.min(...chunk.ranges.map((r) => r.start));
    const end = Math.max(...chunk.ranges.map((r) => r.end));
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > markdown.length
    )
      throw new Error('Invalid parent section source range');
    let heading = -1;
    for (const h of headings) {
      if (h > start) break;
      heading = h;
    }
    const scopes = chunk.ranges.map(({ source: s }) => [
      s?.page,
      s?.slide,
      s?.sheet,
      s?.partition,
      s?.pdfFooter,
    ]);
    const key = JSON.stringify([
      heading,
      chunk.headingPath,
      scopes.filter(
        (s, i) =>
          i === 0 ||
          JSON.stringify(s) !== JSON.stringify(scopes[i - 1]),
      ),
    ]);
    const previous = groups.at(-1);
    if (
      previous &&
      previous.key === key &&
      previous.last === index - 1
    ) {
      previous.last = index;
      previous.end = Math.max(previous.end, end);
    } else groups.push({ key, first: index, last: index, start, end });
  });
  for (const group of groups) {
    const section: ParentSection = {
      schema: 'parent-section-v1',
      id: createHash('sha256')
        .update(JSON.stringify([documentId, contentId, group]))
        .digest('hex'),
      headingPath: [...chunks[group.first].headingPath],
      firstChunk: group.first,
      lastChunk: group.last,
      start: group.start,
      end: group.end,
    };
    for (let index = group.first; index <= group.last; index++)
      output[index] = section;
  }
  return output;
}
