import { describe, expect, it } from 'vitest';
import { parseTable } from '../../ingestion/tables/parse-table';
import { tableLocations } from './table-location-mentions';

describe('table location mentions', () => {
  it('links destination cells only to the chunk containing their rows', () => {
    const table = parseTable(
      [
        '| ID | Destination | Pallets |',
        '| --- | --- | --- |',
        '| 1 | East Port | 9 |',
        '| 2 | East Port | 8 |',
        '| 3 | Zebrafish Quay | 0 |',
      ].join('\n'),
    );
    const mentions = tableLocations([table]);
    expect(
      mentions({ tableId: table.id, tableRowStart: 2, tableRowEnd: 3 }),
    ).toEqual([{ name: 'East Port', type: '地点' }]);
    expect(
      mentions({ tableId: table.id, tableRowStart: 4, tableRowEnd: 4 }),
    ).toEqual([{ name: 'Zebrafish Quay', type: '地点' }]);
    expect(
      mentions({
        tableId: table.id,
        tableRowStart: 4,
        tableRowEnd: 4,
        tableColumn: 2,
      }),
    ).toEqual([]);
    expect(
      mentions({ tableId: 'other', tableRowStart: 4, tableRowEnd: 4 }),
    ).toEqual([]);
    expect(mentions({ tableId: table.id })).toEqual([]);
  });

  it('leaves generic destinations outside a shipping table to the extractor', () => {
    const table = parseTable(
      '| Origin | Destination |\n| --- | --- |\n| local | /tmp/backup |',
    );
    expect(
      tableLocations([table])({
        tableId: table.id,
        tableRowStart: 2,
        tableRowEnd: 2,
      }),
    ).toEqual([]);
  });

  it('keeps exact names in a Chinese destination column and omits placeholders and untyped cells', () => {
    const table = parseTable(
      [
        '| 目的港 | 备注 |',
        '| --- | --- |',
        '| 青石码头 | 西站 |',
        '| 未知 | 北港 |',
        '| 120 | 东港 |',
        '|  | 南港 |',
      ].join('\n'),
    );
    expect(
      tableLocations([table])({
        tableId: table.id,
        tableRowStart: 1,
        tableRowEnd: 5,
      }),
    ).toEqual([{ name: '青石码头', type: '地点' }]);
  });
});
