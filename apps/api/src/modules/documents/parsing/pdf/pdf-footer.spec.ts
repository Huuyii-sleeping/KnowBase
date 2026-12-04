import { describe, expect, it } from 'vitest';
import { structuredChunks } from '../../../pipeline/chunk/structured-chunks';
import { locateSource } from '../../../rag/source-location';
import { mineruResult } from '../mineru/mineru-result';
import { pdfFooterText } from './pdf-footer';

describe('PDF footer retention', () => {
  it.each(['Page 1', 'Page 1 of 9', '第 1 頁', '1 / 9', '－１－'])(
    'ignores pagination marker %s',
    (marker) => expect(pdfFooterText(marker, 1)).toBe(''),
  );
  it('keeps longer business text with digits even when a separate page marker is present', () => {
    expect(
      pdfFooterText('Page 1 of 9\nApproval expires in 30 days.\n2026', 1),
    ).toBe('Approval expires in 30 days. 2026');
  });
  it('persists OCR footer text with its original page and isolates it from the final section heading', async () => {
    const pages = [
      {
        page_idx: 0,
        blocks: [
          { type: 'paragraph_title', level: 2, content: 'Dispatch' },
          { type: 'text', content: 'Complete the readings.' },
          {
            type: 'footer',
            content: 'Page 1 of 2\nReviewer unassigned',
            bbox: [0.1, 0.9, 0.6, 0.95],
          },
          { type: 'page_number', content: 'Page 1' },
        ],
      },
      {
        page_idx: 1,
        blocks: [{ type: 'footer', content: 'Approval expires in 30 days.' }],
      },
    ];
    const result = await mineruResult(
      new Map([
        [
          'structured_content.json',
          Buffer.from(JSON.stringify({ is_full_document: true, pages })),
        ],
        [
          'middle_json.json',
          Buffer.from('{"schema":"docvortex.middle","schema_version":"2.0"}'),
        ],
        ['markdown.md', Buffer.from('original')],
      ]),
      'scan.pdf',
      {
        documentId: 'doc',
        uploadAsset: async ({ type }) => ({
          type: type!,
          objectKey: 'raw',
          url: '/raw',
        }),
      },
      10,
    );

    expect(result.markdown).not.toContain('Page 1');
    expect(result.quality?.issues).toMatchObject([
      { code: 'NO_PAGE_TEXT', page: 2 },
    ]);
    const footer = result.blocks!.find(
      (block) => block.text === 'Reviewer unassigned',
    )!;
    expect(footer.source).toMatchObject({
      page: 1,
      pdfFooter: true,
      blockIndex: 2,
      bbox: [0.1, 0.9, 0.6, 0.95],
    });
    const chunks = await structuredChunks(result.blocks!, {
      size: 1000,
      overlap: 150,
    });
    const firstFooter = chunks.find(
      (chunk) => chunk.content === 'Reviewer unassigned',
    )!;
    expect(locateSource('application/pdf', firstFooter.ranges)).toEqual({
      kind: 'pdf',
      page: 1,
    });
    const secondFooter = chunks.find(
      (chunk) => chunk.content === 'Approval expires in 30 days.',
    )!;
    expect(locateSource('application/pdf', secondFooter.ranges)).toEqual({
      kind: 'pdf',
      page: 2,
    });
  });
});
