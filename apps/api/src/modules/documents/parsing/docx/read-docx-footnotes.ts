import { DomUtils, parseDocument } from 'htmlparser2';
import JSZip from 'jszip';
import { posix } from 'node:path';

const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
type XmlNode = ReturnType<typeof parseDocument>['children'][number];

export const canonicalNoteText = (text: string) =>
  text.normalize('NFC').replace(/\s+/gu, ' ').trim();

interface FootnoteReference {
  id: string;
  anchor: string;
  anchorUnique: boolean;
  paragraph: number;
  text?: string;
}

async function readPart(zip: JSZip, name: string) {
  const file = zip.file(name);
  if (!file) return;
  const limit = 8 * 1024 * 1024;
  const size = (file as unknown as { _data?: { uncompressedSize: number } })
    ._data?.uncompressedSize;
  if (size === undefined || size > limit)
    throw new Error('Word footnote XML exceeds byte budget');
  const bytes = await file.async('nodebuffer');
  if (bytes.length > limit)
    throw new Error('Word footnote XML exceeds byte budget');
  return parseDocument(bytes.toString('utf8'), { xmlMode: true });
}

function wordElements(
  root: ReturnType<typeof parseDocument>,
  element: string,
) {
  const tag = root.children.find(DomUtils.isTag);
  if (!tag) throw new Error('Missing Word XML root');
  const prefix = tag.name.includes(':') ? tag.name.split(':')[0] : '';
  const namespace = tag.attribs[prefix ? 'xmlns:' + prefix : 'xmlns'];
  if (!wordNamespaces.has(namespace))
    throw new Error('Unknown Word XML namespace');
  const prefixTag = prefix ? prefix + ':' : '';
  const attribute = (
    node: { attribs: Record<string, string> },
    name: string,
  ) => node.attribs[prefixTag + name];
  const elements = (node: XmlNode, name: string) =>
    DomUtils.getElementsByTagName(prefixTag + name, node);
  const text = (node: XmlNode) =>
    elements(node, 't')
      .map((part) => DomUtils.textContent(part))
      .join('');
  if (tag.name !== prefixTag + element)
    throw new Error('Unexpected Word XML root');
  return { elements, attribute, text };
}

export async function readDocxFootnotes(
  bytes: Buffer,
): Promise<FootnoteReference[]> {
  const zip = await JSZip.loadAsync(bytes);
  const document = await readPart(zip, 'word/document.xml');
  if (!document) throw new Error('Missing Word document XML');
  const word = wordElements(document, 'document');
  const paragraphs = word.elements(document, 'p');
  const anchors = paragraphs.map((paragraph) =>
    canonicalNoteText(word.text(paragraph)),
  );
  const counts = new Map<string, number>();
  for (const anchor of anchors)
    counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
  const refs: FootnoteReference[] = paragraphs.flatMap((paragraph, index) => {
    const anchor = anchors[index];
    return word.elements(paragraph, 'footnoteReference').map((ref) => ({
      id: word.attribute(ref, 'id') ?? '',
      paragraph: index + 1,
      anchor,
      anchorUnique: counts.get(anchor) === 1,
    }));
  });
  if (!refs.length) return [];
  if (refs.length > 256)
    throw new Error('Word footnotes exceed count budget');
  const rels = await readPart(zip, 'word/_rels/document.xml.rels');
  const targets = DomUtils.getElementsByTagName(
    (tag) => tag.split(':').at(-1) === 'Relationship',
    rels?.children ?? [],
  ).filter(({ attribs }) =>
    [
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes',
      'http://purl.oclc.org/ooxml/officeDocument/relationships/footnotes',
    ].includes(attribs.Type),
  );
  const target = targets[0]?.attribs.Target;
  if (
    targets.length !== 1 ||
    targets[0].attribs.TargetMode === 'External' ||
    !target ||
    !/^(?:\/word\/)?[\w.-]+\.xml$/.test(target)
  )
    return refs;
  const path = target.startsWith('/')
    ? target.slice(1)
    : posix.join('word', target);
  const part = await readPart(zip, path);
  if (!part) return refs;
  const notes = wordElements(part, 'footnotes');
  const byId = new Map<string, string>();
  for (const note of notes.elements(part, 'footnote')) {
    const id = notes.attribute(note, 'id');
    const type = notes.attribute(note, 'type');
    if (!id || !/^-?\d+$/.test(id) || (type && type !== 'normal')) continue;
    if (byId.has(id)) throw new Error('Duplicate Word footnote ID');
    const text = notes.elements(note, 'p').map(notes.text).join(' ').trim();
    if (text.length > 32000)
      throw new Error('Word footnote exceeds text budget');
    byId.set(id, text);
  }
  return refs.map((ref) => ({ ...ref, text: byId.get(ref.id) }));
}
