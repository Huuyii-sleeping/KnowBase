import { describe, expect, it } from 'vitest';
import { structuredChunks } from '../../../pipeline/chunk/structured-chunks';
import { ParsedDocument } from '../file-parser.types';
import { restoreHtmlSourceStructure } from './html-source-structure';

const table =
  '<table><caption>Exception matrix</caption><thead><tr><th colspan="3">Bay checks</th></tr><tr><th>Code</th><th>Result</th><th>Decision</th></tr></thead><tbody><tr><td rowspan="2">H93</td><td>0</td><td>Release</td></tr><tr><td></td><td>Hold</td></tr></tbody></table>';
const body =
  '<article><p>Check access first.</p><ol start="3"><li>Check seals<ul><li>Call the lead</li></ul></li><li>Verify custody</li></ol>' +
  table +
  '<h2>Escalation</h2><p>Log the decision.</p></article>';
const original = (): ParsedDocument => ({
  markdown: '# Return procedure\n\n',
  ready: true,
  parser: 'mineru',
  warnings: [],
  assets: [{ type: 'attachment', objectKey: 'raw', url: '/raw' }],
  sections: [{ start: 0, end: 20, source: { partition: 1 } }],
});

describe('static HTML source structure', () => {
  it('recovers omitted nested lists and canonical cells without losing order or raw evidence', async () => {
    const result = original();
    expect(
      restoreHtmlSourceStructure(
        result,
        Buffer.from('<!doctype html><title>Return procedure</title>' + body),
      ),
    ).toBe(true);
    expect(result.markdown).toMatch(
      /3\.\s+Check seals\n +-\s+Call the lead\n4\.\s+Verify custody/u,
    );
    expect(result.markdown.indexOf('Call the lead')).toBeLessThan(
      result.markdown.indexOf('Exception matrix'),
    );
    expect(result.markdown).toMatch(/^# Return procedure/u);
    expect(result.assets.map((a) => a.objectKey)).toEqual(['raw']);
    expect(result.sections).toEqual([]);
    expect(result.ready).toBe(true);
    const recovered = result.blocks!.find((block) => block.table)!.table!;
    expect(recovered.caption).toBe('Exception matrix');
    expect(recovered.cells).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'Bay checks', columnSpan: 3 }),
        expect.objectContaining({ text: 'H93', rowSpan: 2 }),
        expect.objectContaining({ text: '0', row: 3, column: 2 }),
        expect.objectContaining({ text: '', row: 4, column: 2 }),
      ]),
    );
    const chunks = await structuredChunks(result.blocks!, {
      size: 1000,
      overlap: 150,
    });
    expect(
      chunks.some(
        (chunk) =>
          chunk.content.includes('Check seals') &&
          chunk.content.includes('Call the lead'),
      ),
    ).toBe(true);
    expect(
      chunks.some((chunk) => chunk.content.includes('| H93 | 0 | Release |')),
    ).toBe(true);
  });

  it('drops hidden and inert markup and serializes only table attributes', () => {
    const result = original();
    const source = body
      .replace(
        '<article>',
        '<article><script>hiddenCode()</script><div hidden>hiddenText</div>',
      )
      .replace('colspan="3"', 'colspan="3" onclick="handler()"')
      .replace('Bay checks', '&lt;Bay checks&gt;');
    expect(restoreHtmlSourceStructure(result, Buffer.from(source))).toBe(
      true,
    );
    expect(result.markdown).not.toMatch(/hiddenCode|hiddenText|onclick/u);
    expect(
      result.blocks!.find((block) => block.table)!.table!.cells[0].text,
    ).toBe('<Bay checks>');
  });

  it.each([
    Buffer.from([0xff]),
    Buffer.from(
      body.replace('<article>', '<article><img src="/diagram.png">'),
    ),
    Buffer.from(body.replace('<ol start="3">', '<ol reversed>')),
    Buffer.from(body.replace('rowspan="2"', 'rowspan="200"')),
  ])(
    'keeps the existing parser result when source structure cannot be reconstructed',
    (bytes) => {
      const result = original();
      expect(restoreHtmlSourceStructure(result, bytes)).toBe(false);
      expect(result).toEqual(original());
    },
  );
});
