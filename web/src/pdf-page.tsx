/// <reference types="vite/client" />

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerURL from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export default function PDFPage({ url, page, failed }: {
  url: string;
  page: number;
  failed: (message: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdfDocument, setPDFDocument] = useState<PDFDocumentProxy>();
  const [renderedPage, setRenderedPage] = useState<number>();

  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (!active) return;
      GlobalWorkerOptions.workerSrc = workerURL;
      task = getDocument({ url, useWasm: false });
      const result = await task.promise;
      if (active) setPDFDocument(result);
    }
    void load().catch(() => {
      if (active) failed("無法載入 PDF 預覽。請重試或下載原檔。");
    });
    return () => {
      active = false;
      void task?.destroy().catch(() => {});
    };
  }, [url, failed]);

  useEffect(() => {
    const target = canvas.current;
    if (!pdfDocument || !target) return;
    if (page > pdfDocument.numPages) {
      failed(`這份 PDF 共有 ${pdfDocument.numPages} 頁。請輸入有效的頁碼。`);
      return;
    }
    let active = true;
    let rendering: RenderTask | undefined;
    setRenderedPage(undefined);
    async function render(target: HTMLCanvasElement, pdf: PDFDocumentProxy) {
      const source = await pdf.getPage(page);
      if (!active) return;
      const { width, height } = source.getViewport({ scale: 1 });
      const viewport = source.getViewport({ scale: Math.min(1200 / width, 2400 / height) });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      rendering = source.render({ canvas: target, viewport });
      await rendering.promise;
      if (active) setRenderedPage(page);
    }
    void render(target, pdfDocument).catch(() => {
      if (active) failed("無法顯示這一頁 PDF。請重試或下載原檔。");
    });
    return () => {
      active = false;
      rendering?.cancel();
    };
  }, [pdfDocument, page, failed]);

  return <>
    {renderedPage !== page && <p role="status">載入 PDF 預覽中…</p>}
    <canvas ref={canvas} hidden={renderedPage !== page}
      className="file-pdf-page" role="img" aria-label={`PDF 第 ${page} 頁`} />
  </>;
}
