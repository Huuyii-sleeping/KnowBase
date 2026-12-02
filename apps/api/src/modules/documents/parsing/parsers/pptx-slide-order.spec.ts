import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { presentationSlideOrder } from './pptx-slide-order';

describe('presentationSlideOrder', () => {
  it('uses the presentation relationship order and degrades when the manifest is incomplete', async () => {
    const zip = new JSZip();
    zip.file(
      'ppt/presentation.xml',
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="b"/><p:sldId id="257" r:id="a"/></p:sldIdLst><p:extLst><p:ext><p14:sectionLst><p14:section><p14:sldIdLst><p14:sldId id="257"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>',
    );
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      '<Relationships><Relationship Id="a" Type="openxml/slide" Target="slides/slide1.xml"/><Relationship Id="b" Type="openxml/slide" Target="slides/slide4.xml"/></Relationships>',
    );
    zip.file('ppt/slides/slide1.xml', '<p:sld/>');
    zip.file('ppt/slides/slide4.xml', '<p:sld/>');
    await expect(presentationSlideOrder(zip)).resolves.toEqual([
      'ppt/slides/slide4.xml',
      'ppt/slides/slide1.xml',
    ]);
    zip.remove('ppt/slides/slide4.xml');
    await expect(presentationSlideOrder(zip)).resolves.toBeUndefined();
  });
});
