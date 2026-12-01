import { posix } from 'node:path';
import { parseDocument, DomUtils } from 'htmlparser2';
import type JSZip from 'jszip';

export async function presentationSlideOrder(
  zip: JSZip,
): Promise<string[] | undefined> {
  const presentation = await zip.file('ppt/presentation.xml')?.async('string');
  const relationships = await zip
    .file('ppt/_rels/presentation.xml.rels')
    ?.async('string');
  if (!presentation || !relationships) return;
  const parse = (xml: string) => parseDocument(xml, { xmlMode: true }).children;
  const targets = new Map(
    DomUtils.getElementsByTagName('Relationship', parse(relationships))
      .filter(
        ({ attribs }) =>
          attribs.Type?.endsWith('/slide') && attribs.TargetMode !== 'External',
      )
      .map(({ attribs }) => [
        attribs.Id,
        attribs.Target?.startsWith('/')
          ? posix.normalize(attribs.Target).slice(1)
          : posix.normalize(posix.join('ppt', attribs.Target ?? '')),
      ]),
  );
  const order = DomUtils.findAll(
    (tag) => tag.name.split(':').at(-1) === 'sldId',
    parse(presentation),
  ).map(({ attribs }) => {
    const id = Object.keys(attribs).find((key) => key.endsWith(':id'));
    return id ? targets.get(attribs[id]) : undefined;
  });
  if (
    order.length &&
    order.every((file): file is string =>
      Boolean(file && /^ppt\/slides\/[^/]+\.xml$/.test(file) && zip.file(file)),
    )
  )
    return order;
}
