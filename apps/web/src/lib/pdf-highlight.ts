import type { TextItem } from 'pdfjs-dist/types/src/display/api';

const normalize = (text: string) =>
  text.normalize('NFC').replace(/\s+/g, ' ').trim();

export function matchingPdfItems(
  excerpt: string,
  items: TextItem[],
): TextItem[] {
  const lines = [
    ...new Set(
      excerpt
        .split('\n')
        .filter((line) => !/^#{1,6}\s/.test(line))
        .map(normalize)
        .filter(Boolean),
    ),
  ];
  return lines.flatMap((line) => {
    const matches = items.filter((item) => normalize(item.str) === line);
    return matches.length === 1 ? matches : [];
  });
}
