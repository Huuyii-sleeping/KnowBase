import { describe, expect, it } from 'vitest';
import { locateSource } from './source-location';

describe('locateSource', () => {
  it('uses physical pages only when all indexed ranges agree', () => {
    const range = { start: 0, end: 20, source: { page: 2 } };
    expect(locateSource('application/pdf', [range])).toEqual({
      kind: 'pdf',
      page: 2,
    });
    expect(
      locateSource('application/pdf', [
        range,
        { start: 20, end: 30, source: { page: 3 } },
      ]),
    ).toEqual({ kind: 'original' });
    expect(
      locateSource('application/pdf', [
        { start: 10, end: 20, source: { partition: 2, bbox: [0, 0, 1, 1] } },
      ]),
    ).toEqual({ kind: 'original' });
  });

  it('reports the indexed slide and worksheet without inventing a cell', () => {
    expect(
      locateSource(
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        [
          {
            start: 10,
            end: 20,
            source: { slide: 2, slideOrderVerified: true },
          },
        ],
      ),
    ).toEqual({ kind: 'slide', slide: 2 });
    expect(
      locateSource(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        [
          {
            start: 10,
            end: 20,
            source: { sheet: 'Summary', rowStart: 1, rowEnd: 100 },
          },
        ],
      ),
    ).toEqual({ kind: 'sheet', sheet: 'Summary' });
  });
  it('returns native worksheet data cells without including repeated headers', () => {
    const mime =
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const source = {
      sheet: 'Summary',
      worksheetColumns: 29,
      rowStart: 1,
      rowEnd: 12,
      tableId: 'table',
      tableRowStart: 4,
      tableRowEnd: 6,
    };
    expect(locateSource(mime, [{ start: 0, end: 15, source }])).toEqual({
      kind: 'sheet',
      sheet: 'Summary',
      cellRange: 'A4:AC6',
    });
    expect(
      locateSource(mime, [
        {
          start: 0,
          end: 15,
          source: { ...source, tableColumn: 27, tableRowEnd: 4 },
        },
      ]),
    ).toEqual({ kind: 'sheet', sheet: 'Summary', cellRange: 'AA4' });
    expect(
      locateSource(mime, [
        {
          start: 0,
          end: 15,
          source: { ...source, tableRowEnd: 13 },
        },
      ]),
    ).toEqual({ kind: 'sheet', sheet: 'Summary' });
  });
});
