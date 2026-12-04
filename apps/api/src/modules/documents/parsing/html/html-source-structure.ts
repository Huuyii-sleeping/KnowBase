import { DomUtils, parseDocument } from 'htmlparser2';
import TurndownService from 'turndown';
import { markdownBlocks } from '../../../ingestion/markdown-blocks';
import { ParsedDocument } from '../file-parser.types';

export const HTML_SOURCE_STRATEGY = 'html-source-structure-v1';

type Node = ReturnType<typeof parseDocument>['children'][number];
const omitted = new Set(['script', 'style', 'template', 'head', 'title']);
const supported = new Set([
  'html',
  'body',
  'main',
  'article',
  'section',
  'header',
  'footer',
  'aside',
  'nav',
  'div',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'blockquote',
  'strong',
  'b',
  'em',
  'i',
  'pre',
  'code',
  'hr',
  'ul',
  'ol',
  'li',
  'table',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
]);
const tableParts = new Set([
  'table',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
]);
const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (value: string) =>
  escapeHtml(value).replace(/"/g, '&quot;');

/** Reconstruct the searchable document for static HTML with supported structure. */
export function restoreHtmlSourceStructure(
  result: ParsedDocument,
  bytes: Buffer,
): boolean {
  // Keep the parser's existing resource links and offsets on documents with evidence.
  if (bytes.length > 4 * 1024 * 1024 || result.evidence?.length) return false;
  try {
    const doc = parseDocument(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
    let nodes = 0;
    let tables = 0;
    let nestedLists = false;
    const render = (
      node: Node,
      depth = 0,
      insideList = false,
      insideTable = false,
    ): string => {
      if (++nodes > 100000 || depth > 100)
        throw new Error('HTML exceeds DOM budget');
      if (node.type === 'text') return escapeHtml(node.data);
      if (!DomUtils.isTag(node)) return '';
      const { name, attribs } = node;
      if (
        omitted.has(name) ||
        'hidden' in attribs ||
        attribs['aria-hidden'] === 'true'
      )
        return '';
      if (
        !supported.has(name) ||
        'style' in attribs ||
        (name === 'ol' && 'reversed' in attribs) ||
        (name === 'li' && 'value' in attribs)
      )
        throw new Error('Unsupported static HTML structure');
      const list = name === 'ul' || name === 'ol';
      nestedLists ||= list && insideList;
      if (name === 'table') tables++;
      // Table text and spans are authoritative only when the content fits the canonical table reader.
      if (insideTable && (list || name === 'table' || name === 'pre'))
        throw new Error('Unsupported table content');
      const children = node.children
        .map((child) =>
          render(
            child,
            depth + 1,
            insideList || list,
            insideTable || name === 'table',
          ),
        )
        .join('');
      const keys =
        name === 'ol'
          ? ['start']
          : ['th', 'td'].includes(name)
            ? ['rowspan', 'colspan', 'scope']
            : [];
      if (
        name === 'ol' &&
        attribs.start !== undefined &&
        (!/^\d{1,8}$/.test(attribs.start) || Number(attribs.start) < 1)
      )
        throw new Error('Unsupported ordered list start');
      const attrs = keys
        .filter((key) => attribs[key] !== undefined)
        .map((key) => ' ' + key + '="' + escapeAttribute(attribs[key]) + '"')
        .join('');
      return name === 'br' || name === 'hr'
        ? '<' + name + '>'
        : '<' + name + attrs + '>' + children + '</' + name + '>';
    };
    const html = doc.children.map((node) => render(node)).join('');
    if (!nestedLists && !tables) return false;
    const originalBlocks =
      result.blocks ?? markdownBlocks(result.markdown, result.sections);
    if (
      !nestedLists &&
      originalBlocks.filter((block) => block.table).length >= tables
    )
      return false;

    const converter = new TurndownService({
      headingStyle: 'atx',
      bulletListMarker: '-',
      codeBlockStyle: 'fenced',
    });
    converter.keep((node) => tableParts.has(node.nodeName.toLowerCase()));
    const originalTitle = originalBlocks[0];
    const body = converter.turndown(html).trim();
    const markdown =
      (originalTitle?.kind === 'heading' &&
      !/^#\s/u.test(body) &&
      !body.startsWith(originalTitle.text)
        ? originalTitle.text + '\n\n' + body
        : body) + '\n';
    if (Buffer.byteLength(markdown) > 4 * 1024 * 1024) return false;
    const blocks = markdownBlocks(markdown);
    if (
      blocks.filter((block) => block.table).length !== tables ||
      (nestedLists && !blocks.some((block) => block.kind === 'list'))
    )
      return false;
    result.markdown = markdown;
    result.blocks = blocks;
    // A local DOM has document order but no engine partition or page coordinates.
    result.sections = [];
    result.parseStrategy =
      (result.parseStrategy ?? 'mineru') + ':' + HTML_SOURCE_STRATEGY;
    result.provenance = {
      ...result.provenance,
      htmlStructure: HTML_SOURCE_STRATEGY,
    };
    return true;
  } catch {
    return false;
  }
}
