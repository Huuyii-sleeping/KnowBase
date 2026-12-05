import { describe, expect, it } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { MarkdownChunkerService } from './markdown-chunker.service';
import { parentSections } from './parent-sections';

async function layout(markdown: string, sections?: any[]) {
  const chunks = await new MarkdownChunkerService(
    new ConfigService({ RAG_CHUNK_SIZE: 80, RAG_CHUNK_OVERLAP: 0 }),
  ).splitStructured(markdown, sections);
  return {
    chunks,
    parents: parentSections('doc', 'body', markdown, chunks),
  };
}
describe('parent section metadata', () => {
  it('groups adjacent children without changing their content or ranges', async () => {
    const markdown =
      '# A\n\n' +
      '申请材料需要负责人核对。'.repeat(30) +
      '\n\n# B\n\n其他业务规定。';
    const { chunks, parents } = await layout(markdown);
    const before = structuredClone(chunks);
    expect(parents.length).toBe(chunks.length);
    expect(parents[0]!.lastChunk).toBeGreaterThan(0);
    expect(parents[0]!.id).not.toBe(parents.at(-1)!.id);
    expect(parentSections('doc', 'body', markdown, chunks)).toEqual(
      parents,
    );
    expect(
      parentSections('doc', 'new-body', markdown, chunks)[0]!.id,
    ).not.toBe(parents[0]!.id);
    expect(chunks).toEqual(before);
  });
  it('keeps repeated identical headings as separate occurrences and ignores code headings', async () => {
    const markdown =
      '# A\n\n第一次。\n\n# A\n\n第二次。\n\n```md\n# Fake\n示例\n```\n\n第三次。';
    const { parents } = await layout(markdown);
    expect(parents[0]!.id).not.toBe(parents[1]!.id);
    expect(new Set(parents.slice(1).map((p) => p!.id)).size).toBe(1);
  });
  it('does not join different pages, sheets or unlocated legacy chunks', async () => {
    const markdown = '第一页。\n\n第二页。';
    const { parents } = await layout(markdown, [
      { start: 0, end: 4, source: { page: 1 } },
      { start: 6, end: markdown.length, source: { page: 2 } },
    ]);
    expect(parents[0]!.id).not.toBe(parents[1]!.id);
    expect(
      parentSections('doc', 'body', 'x', [{ content: 'x' } as any]),
    ).toEqual([undefined]);
  });
  it('rejects invalid ranges before index activation', () => {
    expect(() =>
      parentSections('d', 'c', 'x', [
        { headingPath: [], ranges: [{ start: 0, end: 5 }] } as any,
      ]),
    ).toThrow('range');
    expect(parentSections('d', 'c', '', [])).toEqual([]);
  });
});
