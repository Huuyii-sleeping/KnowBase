import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { XlsxParser } from '../parsers/xlsx.parser';
import { normalizeWorksheetXml } from './read-workbook';
import { XlsxEvidenceExtractor } from './xlsx-evidence.extractor';

const namespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

describe('SpreadsheetML namespace aliases', () => {
  it('preserves formula cache zero, uncached formulas, merges and sheet names', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Input sheet').addRow([-6.5, 6.5]);
    const summary = workbook.addWorksheet('Review totals');
    summary.addRow(['Measure', 'Result']);
    summary.addRow([
      'Net drift',
      { formula: "SUM('Input sheet'!A1:B1)", result: 0 },
    ]);
    summary.addRow(['Pending offset', { formula: "'Input sheet'!C1" }]);
    summary.mergeCells('A4:B4');
    summary.getCell('A4').value = 'Review';
    const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
    for (const name of [
      'xl/workbook.xml',
      'xl/sharedStrings.xml',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]) {
      const xml = await zip.file(name)!.async('string');
      zip.file(
        name,
        xml
          .replace(/<(\/?)([A-Za-z][\w-]*)(?=[\s/>])/g, '<$1m:$2')
          .replace(`xmlns="${namespace}"`, `xmlns:m="${namespace}"`),
      );
    }
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const result = await new XlsxEvidenceExtractor().extract(bytes);
    const summaryRows = result.evidence.filter(
      (unit) => unit.source.sheet === 'Review totals',
    );
    expect(summaryRows[0].data.merges).toEqual(['A4:B4']);
    expect(summaryRows[1].data.cells).toContainEqual(
      expect.objectContaining({
        address: 'B2',
        formula: "SUM('Input sheet'!A1:B1)",
        cachedResult: 0,
        hasCachedResult: true,
        text: '0',
      }),
    );
    expect(summaryRows[2].data.cells).toContainEqual(
      expect.objectContaining({
        address: 'B3',
        cachedResult: null,
        hasCachedResult: false,
      }),
    );
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: 'XLSX_FORMULA_RESULT_MISSING',
        evidenceId: summaryRows[2].id,
      }),
    ]);
    const parsed = await new XlsxParser().parse(bytes, 'review.xlsx', {
      documentId: 'doc',
      uploadAsset: async () => {
        throw new Error('unexpected asset');
      },
    });
    expect(parsed.markdown).toMatch(/\| Net drift +\| +0 +\|/);
    expect(parsed.markdown).toMatch(/\| Pending offset +\| +\|/);
    expect(parsed.sections?.[1].source.sheet).toBe('Review totals');
  });

  it('touches element names only, leaving formula text and extension namespaces intact', () => {
    const xml = `<a:worksheet xmlns:a="${namespace}" xmlns:ext="urn:ext"><a:f><![CDATA[x <a:f> y]]></a:f><!-- <a:f> --><ext:item ext:target="a:f" /></a:worksheet>`;
    expect(normalizeWorksheetXml(xml)).toBe(
      `<worksheet xmlns="${namespace}" xmlns:a="${namespace}" xmlns:ext="urn:ext"><f><![CDATA[x <a:f> y]]></f><!-- <a:f> --><ext:item ext:target="a:f" /></worksheet>`,
    );
    const rebound = `<a:worksheet xmlns:a="${namespace}"><a:foreign xmlns:a="urn:other"/></a:worksheet>`;
    const mixed = `<a:worksheet xmlns:a="${namespace}"><foreign/></a:worksheet>`;
    expect(normalizeWorksheetXml(rebound)).toBe(rebound);
    expect(normalizeWorksheetXml(mixed)).toBe(mixed);
  });
});
