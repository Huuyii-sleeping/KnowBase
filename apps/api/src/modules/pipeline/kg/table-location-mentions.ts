import type { TableData } from '../../ingestion/tables/table.types';
import type { SourceLocation } from '../../ingestion/document-structure';
import type { GraphExtractionEntity } from './graph-extractor.types';

export const TABLE_LOCATION_MENTION_POLICY = 'table-location-mentions-v1';

const locationHeaders = new Set([
  'destination port',
  '目的地',
  '目的港',
  '到达港',
]);
const shippingHeaders = new Set([
  'pallets',
  'tracking number',
  'shipment id',
  '运单号',
  '托盘数',
]);
const emptyLocations = new Set([
  'n/a',
  'na',
  'none',
  'null',
  'unknown',
  '待定',
  '未知',
  '无',
]);

export function tableLocations(
  tables: readonly TableData[],
): (source?: SourceLocation) => GraphExtractionEntity[] {
  const byTable = new Map<string, Map<number, GraphExtractionEntity[]>>();
  for (const table of tables) {
    if (table.headerRows.length !== 1) continue;
    const header = table.cells.filter(
      (cell) => cell.row === table.headerRows[0] && cell.columnSpan === 1,
    );
    const shippingTable = header.some((cell) =>
      shippingHeaders.has(cell.text.trim().toLowerCase()),
    );
    const columns = new Set(
      header
        .filter((cell) => {
          const label = cell.text.trim().toLowerCase();
          return (
            locationHeaders.has(label) ||
            (label === 'destination' && shippingTable)
          );
        })
        .map((cell) => cell.column),
    );
    if (!columns.size) continue;
    const rows = new Map<number, GraphExtractionEntity[]>();
    for (const cell of table.cells) {
      const name = cell.text.trim();
      if (
        cell.header ||
        cell.row === table.headerRows[0] ||
        cell.columnSpan !== 1 ||
        !columns.has(cell.column) ||
        name.length > 255 ||
        !/\p{L}/u.test(name) ||
        emptyLocations.has(name.toLowerCase())
      )
        continue;
      // Repeated values stay associated with the chunks containing their rows.
      const entities = rows.get(cell.row) ?? [];
      entities.push({ name, type: '地点' });
      rows.set(cell.row, entities);
    }
    byTable.set(table.id, rows);
  }

  return (source) => {
    if (
      !source?.tableId ||
      source.tableColumn !== undefined ||
      source.tableRowStart === undefined ||
      source.tableRowEnd === undefined
    )
      return [];
    const rows = byTable.get(source.tableId);
    if (!rows) return [];
    const mentions = new Map<string, GraphExtractionEntity>();
    for (let row = source.tableRowStart; row <= source.tableRowEnd; row++)
      for (const entity of rows.get(row) ?? [])
        mentions.set(entity.name.toLowerCase(), entity);
    return [...mentions.values()];
  };
}
