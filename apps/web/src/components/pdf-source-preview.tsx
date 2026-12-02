import { useEffect, useRef, useState } from 'react';
import {
  AnnotationMode,
  GlobalWorkerOptions,
  getDocument,
  Util,
  type PDFDocumentLoadingTask,
  type RenderTask,
} from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { matchingPdfItems } from '@/lib/pdf-highlight';

GlobalWorkerOptions.workerSrc = worker;

export function PdfSourcePreview({
  url,
  page,
  excerpt,
}: {
  url: string;
  page: number;
  excerpt: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'highlighted' | 'fallback'>(
    'loading',
  );

  useEffect(() => {
    let stopped = false;
    let document: PDFDocumentLoadingTask | undefined;
    let render: RenderTask | undefined;
    const load = async () => {
      const ticket = new URL(url, window.location.href);
      // The application's same-origin API proxy also serves scoped object tickets.
      const previewUrl =
        ticket.pathname === '/api/v1/storage/object'
          ? new URL(ticket.pathname + ticket.search, window.location.origin)
              .href
          : ticket.href;
      document = getDocument({
        url: previewUrl,
        stopAtErrors: true,
        maxImageSize: 16_000_000,
        enableXfa: false,
      });
      const pdf = await document.promise;
      const pdfPage = await pdf.getPage(page);
      const base = pdfPage.getViewport({ scale: 1 });
      // Coordinate validation starts with horizontal, unrotated text.
      if (base.rotation !== 0) throw new Error('Rotated page');
      const viewport = pdfPage.getViewport({
        scale: Math.min(1200 / base.width, 1600 / base.height, 2),
      });
      const text = await pdfPage.getTextContent();
      const matches = matchingPdfItems(
        excerpt,
        text.items.filter((item) => 'str' in item),
      );
      const boxes = matches.flatMap((item) => {
        const [a, b, c, d, left, baseline] = Util.transform(
          viewport.transform,
          item.transform,
        );
        const width = item.width * viewport.scale;
        const height = item.height * viewport.scale;
        if (
          a <= 0 ||
          d >= 0 ||
          Math.abs(b) > 0.001 ||
          Math.abs(c) > 0.001 ||
          ![left, baseline, width, height].every(Number.isFinite) ||
          width <= 0 ||
          height <= 0 ||
          left < 0 ||
          baseline < height ||
          left + width > viewport.width ||
          baseline > viewport.height
        )
          return [];
        return [
          {
            left,
            top: baseline - height,
            width,
            height: Math.min(height * 1.2, viewport.height - baseline + height),
          },
        ];
      });
      if (!boxes.length) throw new Error('No verified text coordinates');
      const element = canvas.current;
      const context = element?.getContext('2d');
      if (stopped || !element || !context) return;
      element.width = Math.ceil(viewport.width);
      element.height = Math.ceil(viewport.height);
      render = pdfPage.render({
        canvas: element,
        viewport,
        annotationMode: AnnotationMode.DISABLE,
      });
      await render.promise;
      if (stopped) return;
      context.fillStyle = 'rgba(250, 204, 21, 0.38)';
      for (const { left, top, width, height } of boxes)
        context.fillRect(left, top, width, height);
      setStatus('highlighted');
    };
    void load().catch(() => {
      if (!stopped) setStatus('fallback');
    });
    return () => {
      stopped = true;
      render?.cancel();
      void document?.destroy().catch(() => undefined);
    };
  }, [url, page, excerpt]);

  const target = `${url}#page=${page}`;
  return (
    <>
      {status === 'loading' && <p>正在核对引用位置…</p>}
      {status === 'highlighted' && <p>已高亮能在原件中核对的引用文字。</p>}
      <canvas
        ref={canvas}
        hidden={status !== 'highlighted'}
        role="img"
        aria-label={`原件第 ${page} 页引用高亮`}
        className="max-h-[70vh] max-w-full object-contain"
      />
      {status === 'fallback' && (
        <>
          <p>当前引用定位到页。</p>
          <iframe src={target} title="原件" className="h-[600px] w-full" />
        </>
      )}
      <a href={target} target="_blank" rel="noreferrer" className="underline">
        打开 PDF 原件
      </a>
    </>
  );
}
