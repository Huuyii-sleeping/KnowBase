import ExcelJS from 'exceljs';
import { Parser } from 'htmlparser2';
import JSZip from 'jszip';

const worksheetNamespace =
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const workbookPart =
  /^xl\/(?:workbook|styles|sharedStrings|worksheets\/sheet\d+|tables\/table\d+)\.xml$/;

/** ExcelJS dispatches on literal XML element names. Accept a consistent namespace alias. */
export function normalizeWorksheetXml(xml: string): string {
  let alias: string | undefined;
  let rootFound = false;
  let addDefaultNamespace = false;
  let supported = true;
  const edits: Array<{ start: number; length: number; replacement: string }> =
    [];
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (!rootFound) {
          rootFound = true;
          const colon = name.indexOf(':');
          if (colon === -1) return;
          const candidate = name.slice(0, colon);
          if (attributes[`xmlns:${candidate}`] !== worksheetNamespace) return;
          if (attributes.xmlns && attributes.xmlns !== worksheetNamespace)
            return;
          alias = candidate;
          addDefaultNamespace = attributes.xmlns === undefined;
          if (addDefaultNamespace)
            edits.push({
              start: parser.startIndex + 1 + name.length,
              length: 0,
              replacement: ` xmlns="${worksheetNamespace}"`,
            });
        }
        if (!alias) return;
        const declaration = attributes[`xmlns:${alias}`];
        if (
          (addDefaultNamespace && !name.includes(':')) ||
          (declaration !== undefined && declaration !== worksheetNamespace) ||
          (attributes.xmlns !== undefined &&
            attributes.xmlns !== worksheetNamespace)
        )
          supported = false;
        if (name.startsWith(alias + ':'))
          edits.push({
            start: parser.startIndex + 1,
            length: alias.length + 1,
            replacement: '',
          });
      },
      onclosetag(name, implied) {
        if (!implied && alias && name.startsWith(alias + ':'))
          edits.push({
            start: parser.startIndex + 2,
            length: alias.length + 1,
            replacement: '',
          });
      },
    },
    { xmlMode: true },
  );
  parser.end(xml);
  if (!supported || !edits.length) return xml;
  let normalized = '';
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    normalized += xml.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.start + edit.length;
  }
  return normalized + xml.slice(cursor);
}

export async function readWorkbook(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  const bytes = entries.reduce(
    (total, entry) =>
      total +
      ((entry as unknown as { _data?: { uncompressedSize?: number } })._data
        ?.uncompressedSize ?? Infinity),
    0,
  );
  if (entries.length > 5000 || bytes > 64 * 1024 * 1024)
    throw new Error('Workbook exceeds expanded byte budget');

  let changed = false;
  for (const entry of entries) {
    if (!workbookPart.test(entry.name)) continue;
    const original = await entry.async('string');
    const normalized = normalizeWorksheetXml(original);
    if (normalized !== original) {
      zip.file(entry.name, normalized);
      changed = true;
    }
  }
  const workbook = new ExcelJS.Workbook();
  const compatible = changed
    ? await zip.generateAsync({ type: 'nodebuffer' })
    : buffer;
  await workbook.xlsx.load(compatible as any);
  return workbook;
}
