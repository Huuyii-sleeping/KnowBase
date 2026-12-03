import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { structuredChunks } from '../../../pipeline/chunk/structured-chunks';
import { evidenceManifest } from '../../evidence/evidence-manifest';
import { ParsedDocument } from '../file-parser.types';
import { restoreDocxFootnotes } from './restore-docx-footnotes';

const namespace =
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const anchor = 'Release follows the housing check.';
const note = 'Clearance excludes lots on hold.';
const text = (value: string, ref = '') =>
  '<w:p><w:r><w:t>' + value + '</w:t>' + ref + '</w:r></w:p>';

async function archive(body: string, target = 'custom-footnotes.xml') {
  const zip = new JSZip();
  zip.file(
    'word/document.xml',
    '<w:document xmlns:w="' +
      namespace +
      '"><w:body>' +
      body +
      '</w:body></w:document>',
  );
  zip.file(
    'word/_rels/document.xml.rels',
    '<Relationships><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="' +
      target +
      '"/></Relationships>',
  );
  zip.file(
    'word/custom-footnotes.xml',
    '<a:footnotes xmlns:a="' +
      namespace +
      '"><a:footnote a:id="0"><a:p><a:r><a:t>' +
      note +
      '</a:t></a:r></a:p></a:footnote></a:footnotes>',
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

const reference = '<w:footnoteReference w:id="0"/>';
function parsed(): ParsedDocument {
  const first = anchor + '\n\n';
  const second = '## Second section\n\n';
  return {
    markdown: first + second,
    ready: true,
    assets: [],
    parser: 'mineru',
    warnings: [],
    quality: { status: 'accepted', issues: [] },
    sections: [
      {
        start: 0,
        end: first.length,
        source: { partition: 1, blockIndex: 2 },
      },
      {
        start: first.length,
        end: first.length + second.length,
        source: { partition: 1, blockIndex: 3 },
      },
    ],
  };
}

describe('Word footnote restoration', () => {
  it('keeps the note with its unique original paragraph in the stored and chunked representation', async () => {
    const result = parsed();
    await restoreDocxFootnotes(
      result,
      await archive(text(anchor, reference)),
    );
    expect(result.ready).toBe(true);
    expect(result.markdown).toContain(
      anchor + ' (Word footnote: ' + note + ')',
    );
    expect(result.markdown.slice(result.sections![1].start)).toBe(
      '## Second section\n\n',
    );
    expect(result.evidence).toMatchObject([
      {
        kind: 'footnote',
        text: note,
        source: { partition: 1, blockIndex: 2 },
        data: {
          referenceId: '0',
          originalParagraph: 1,
          attachment: 'matched_paragraph',
        },
      },
    ]);
    expect(evidenceManifest(result.evidence!, []).count).toBe(1);
    const chunks = await structuredChunks(result.blocks!, {
      size: 1000,
      overlap: 150,
    });
    expect(chunks[0].content).toContain(
      anchor + ' (Word footnote: ' + note + ')',
    );
  });

  it('keeps the note as evidence and requests review when the original paragraph is duplicated', async () => {
    const result = parsed();
    await restoreDocxFootnotes(
      result,
      await archive(text(anchor, reference) + text(anchor)),
    );
    expect(result.markdown).not.toContain(note);
    expect(result.ready).toBe(false);
    expect(result.quality?.issues[0]).toMatchObject({
      code: 'DOCX_FOOTNOTE_ANCHOR_REVIEW',
      evidenceId: 'docx-footnote-1',
    });
    expect(result.evidence?.[0]).toMatchObject({
      text: note,
      source: {},
      data: { attachment: 'needs_review' },
    });
  });

  it('requests review for a dangling reference and leaves ordinary documents accepted', async () => {
    const dangling = parsed();
    await restoreDocxFootnotes(
      dangling,
      await archive(text(anchor, reference), 'missing.xml'),
    );
    expect(dangling.quality?.issues[0].code).toBe(
      'DOCX_FOOTNOTE_BODY_REVIEW',
    );
    const ordinary = parsed();
    await restoreDocxFootnotes(ordinary, await archive(text(anchor)));
    expect(ordinary).toEqual(parsed());
  });

  it('requests review if local Word evidence cannot be read', async () => {
    const result = parsed();
    await restoreDocxFootnotes(result, Buffer.from('invalid zip'));
    expect(result.ready).toBe(false);
    expect(result.quality?.issues[0].code).toBe('DOCX_FOOTNOTES_READ_REVIEW');
  });
});
