import { describe, expect, it } from 'vitest';
import { markdownBlocks } from '../../ingestion/markdown-blocks';
import { structuredChunks } from '../../pipeline/chunk/structured-chunks';
import { locateSource } from '../../rag/source-location';
import { tableEvidence } from '../evidence/table-evidence';
import { pdfTableCorrections } from '../parsing/pdf/pdf-table-review';
import { applyTableCorrections } from './apply-table-corrections';

const header = '| Batch | Quantity | Decision |\n| --- | --- | --- |';
const start = `Table 9. Release schedule\n\n${header}\n| A16 | 120 | Approved |\n| A17 | 360 | Hold until |\n\n`;
const textContinuation = `${header}\n|  |  | lab review |\n| A18 | 45 | Released |`;
const scannedContinuation = [
  '```',
  'Batch                   Quantity               Decision',
  '                                               lab review',
  'A18                    45                      Released',
  '```',
].join('\n');

function draft(
  continuation: string,
  caption = 'Table 9. Release schedule (continued)',
) {
  const next = `${caption}\n\n${continuation}\n\n![table](/asset/1)\n\n`;
  return {
    parseStrategy: 'mineru-v4-adapter-v2:4.2.3:flash:pdf-tables-v3',
    markdown: start + next,
    sections: [
      { start: 0, end: start.length, source: { page: 1 } },
      {
        start: start.length,
        end: start.length + next.length,
        source: { page: 2 },
      },
    ],
    quality: {
      status: 'needs_review' as const,
      issues: [
        {
          code: continuation.startsWith('|')
            ? 'PDF_TABLE_SPLIT_ROW_REVIEW'
            : 'PDF_TABLE_STRUCTURE_REVIEW',
          page: 2,
          message: 'Verify table',
        },
      ],
    },
  };
}

describe('reviewed PDF table corrections', () => {
  it.each([textContinuation, scannedContinuation])(
    'combines a confirmed row and binds only its chunks to both pages',
    async (continuation) => {
      const input = draft(continuation);
      const [correction] = pdfTableCorrections(input);
      expect(correction.after).toEqual([
        'A17',
        '360',
        'Hold until lab review',
      ]);
      const result = applyTableCorrections(input, [correction.id]);
      const blocks = markdownBlocks(result.markdown, result.sections);
      const [left, right] = blocks.filter((block) => block.table);
      expect(left.table!.rowCount).toBe(3);
      expect(right.table!.rowCount).toBe(2);
      expect(
        tableEvidence(left, 'mineru')[0].source.tableContinuation,
      ).toEqual({ row: 3, page: 2 });
      expect(tableEvidence(right, 'mineru')[0].source).toMatchObject({
        page: 2,
      });
      expect(result.markdown).toContain('![table](/asset/1)');
      expect(input.markdown).toContain(continuation);

      const chunks = await structuredChunks(blocks, {
        size: 100,
        overlap: 0,
      });
      const joined = chunks.find((chunk) =>
        chunk.content.includes('Hold until lab review'),
      )!;
      const earlier = chunks.find((chunk) => chunk.content.includes('A16'))!;
      const caption = chunks.find(
        (chunk) => chunk.content.trim() === 'Table 9. Release schedule',
      )!;
      expect(locateSource('application/pdf', joined.ranges)).toEqual({
        kind: 'pdf',
        page: 1,
        continuationPages: [2],
      });
      expect(locateSource('application/pdf', earlier.ranges)).toEqual({
        kind: 'pdf',
        page: 1,
      });
      expect(locateSource('application/pdf', caption.ranges)).toEqual({
        kind: 'pdf',
        page: 1,
      });
    },
  );

  it('restores a confirmed merged title with canonical cell spans and retains values', async () => {
    const markdown =
      '<table><caption>校准 &amp; 复核</caption><thead><tr><th>编号</th><th>偏差</th></tr></thead><tbody><tr><td>A</td><td>0.00</td></tr><tr><td>B</td><td></td></tr></tbody></table>\n\n';
    const input = {
      ...draft(textContinuation),
      markdown,
      sections: [{ start: 0, end: markdown.length, source: { page: 1 } }],
      quality: {
        status: 'needs_review' as const,
        issues: [
          {
            page: 1,
            code: 'PDF_TABLE_ALIGNED_TEXT_REVIEW',
            message: 'Verify table',
          },
        ],
      },
    };
    expect(markdownBlocks(markdown, input.sections)[0].table?.caption).toBe(
      '校准 & 复核',
    );
    const [correction] = pdfTableCorrections(input);
    const result = applyTableCorrections(input, [correction.id]);
    const blocks = markdownBlocks(result.markdown, result.sections);
    const cells = blocks[0].table!.cells;
    expect(cells[0]).toMatchObject({
      row: 1,
      column: 1,
      columnSpan: 2,
      text: '校准 & 复核',
    });
    expect(cells.slice(-4).map((cell) => cell.text)).toEqual([
      'A',
      '0.00',
      'B',
      '',
    ]);
    const [chunk] = await structuredChunks(blocks, { size: 200, overlap: 0 });
    expect(chunk.content).toContain('校准 & 复核 / 偏差');
  });

  it('rejects unrelated and ambiguous pairs and invalid or overlapping selections', () => {
    expect(
      pdfTableCorrections(
        draft(textContinuation, 'Table 9. Release schedule'),
      ),
    ).toEqual([]);
    expect(
      pdfTableCorrections(
        draft(textContinuation, 'Table 10. Release schedule (continued)'),
      ),
    ).toEqual([]);
    expect(
      pdfTableCorrections(
        draft(
          textContinuation.replace(
            '|  |  | lab review |',
            '| A17 |  | lab review |',
          ),
        ),
      ),
    ).toEqual([]);
    expect(
      pdfTableCorrections(
        draft(
          scannedContinuation.replace(
            '                                               lab',
            '                                          lab',
          ),
        ),
      ),
    ).toEqual([]);
    const input = draft(textContinuation);
    const [correction] = pdfTableCorrections(input);
    expect(() => applyTableCorrections(input, ['split-row-0-1'])).toThrow(
      'Unknown table correction',
    );
    expect(() =>
      applyTableCorrections(input, [correction.id, correction.id]),
    ).toThrow('different tables');
  });
});
