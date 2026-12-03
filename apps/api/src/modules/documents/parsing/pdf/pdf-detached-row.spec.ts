import { describe, expect, it } from 'vitest';
import { locateSource } from '../../../rag/source-location';
import { markdownBlocks } from '../../../ingestion/markdown-blocks';
import { structuredChunks } from '../../../pipeline/chunk/structured-chunks';
import { applyTableCorrections } from '../../ingestion/apply-table-corrections';
import { mineruResult } from '../mineru/mineru-result';
import { pdfTableCorrections } from './pdf-table-review';

const header = '| Item | Offset (bar) | Disposition |\n| --- | --- | --- |';
const left = {
  type: 'table',
  content: header + '\n| V31 | -2.40 | Service required |',
  bbox: [0.081, 0.699, 0.919, 0.805],
};
const right = {
  type: 'table',
  content: header + '\n|  |  | seal inspection |\n| V33 | 1.25 | Cleared |',
  bbox: [0.081, 0.158, 0.919, 0.316],
};
const row = [
  { type: 'text', content: 'V32', bbox: [0.096, 0.824, 0.135, 0.842] },
  { type: 'text', content: '0.00', bbox: [0.275, 0.824, 0.318, 0.842] },
  { type: 'text', content: 'Hold until', bbox: [0.515, 0.824, 0.607, 0.842] },
];
type Block = typeof left;

function parse(first: Block[], second: Block[], nextPage = 1) {
  return mineruResult(
    new Map([
      [
        'structured_content.json',
        Buffer.from(
          JSON.stringify({
            is_full_document: true,
            pages: [
              { page_idx: 0, blocks: first },
              { page_idx: nextPage, blocks: second },
            ],
          }),
        ),
      ],
      [
        'middle_json.json',
        Buffer.from('{"schema":"docvortex.middle","schema_version":"2.0"}'),
      ],
      ['markdown.md', Buffer.from('original')],
    ]),
    'file.pdf',
    {
      documentId: 'doc',
      uploadAsset: async ({ type }) => ({
        type: type!,
        objectKey: 'original-parse',
        url: '/asset',
      }),
    },
    20,
  );
}

describe('detached rows at a PDF page break', () => {
  it('requires review and merges only a confirmed row while retaining the two source pages', async () => {
    const result = await parse([left, ...row], [right]);
    expect(result.ready).toBe(false);
    expect(result.quality?.issues).toMatchObject([
      { code: 'PDF_TABLE_DETACHED_ROW_REVIEW', page: 2 },
    ]);
    expect(result.markdown).toContain('V32\n\n0.00\n\nHold until');
    const [correction] = pdfTableCorrections(result);
    expect(correction.after).toEqual([
      'V32',
      '0.00',
      'Hold until seal inspection',
    ]);
    const revised = applyTableCorrections(result, [correction.id]);
    const blocks = markdownBlocks(revised.markdown, revised.sections);
    expect(
      blocks
        .filter((block) => block.kind === 'table')
        .map((block) => block.table?.rowCount),
    ).toEqual([3, 2]);
    expect(revised.markdown.match(/seal inspection/g)).toHaveLength(1);
    const chunks = await structuredChunks(blocks, {
      size: 1000,
      overlap: 150,
    });
    expect(
      locateSource(
        'application/pdf',
        chunks.find((chunk) => chunk.content.includes('V32'))!.ranges,
      ),
    ).toEqual({ kind: 'pdf', page: 1, continuationPages: [2] });
  });

  it.each([
    {
      label: 'a different table title',
      first: [left, ...row],
      second: [
        { ...row[0], content: 'Table 5. An independent table' },
        right,
      ],
    },
    {
      label: 'two independent tables without detached cells',
      first: [left],
      second: [right],
    },
    {
      label: 'text on a different baseline',
      first: [
        left,
        ...row.slice(0, 2),
        { ...row[2], bbox: [0.515, 0.852, 0.607, 0.872] },
      ],
      second: [right],
    },
    {
      label: 'nonadjacent pages',
      first: [left, ...row],
      second: [right],
      page: 2,
    },
  ])(
    'offers no detached-row correction for $label',
    async ({ first, second, page }) => {
      const result = await parse(first, second, page);
      expect(
        result.quality?.issues.some(
          (issue) => issue.code === 'PDF_TABLE_DETACHED_ROW_REVIEW',
        ),
      ).toBe(false);
      expect(pdfTableCorrections(result)).toEqual([]);
    },
  );
});
