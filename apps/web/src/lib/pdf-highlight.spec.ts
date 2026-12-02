import { describe, expect, it } from 'vitest';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { matchingPdfItems } from './pdf-highlight';

const text = (str: string) => ({ str }) as TextItem;

describe('matchingPdfItems', () => {
  it('ignores generated headings, partial matches and ambiguous repeated lines', () => {
    const target = text('Verified original');
    const repeated = text('Repeat');
    expect(
      matchingPdfItems('## Page 2\n\nVerified   original\nPartial\nRepeat', [
        text('Page 2'),
        target,
        text('Partial sentence'),
        repeated,
        repeated,
      ]),
    ).toEqual([target]);
  });
});
