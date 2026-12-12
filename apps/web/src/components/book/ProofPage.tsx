import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

/** Keep the accessible page underneath. Paint only the selected page of the family's actual print file. */
export function ProofPage({ url, number }: { url: string; number: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stopped = false;
    let task: PDFDocumentLoadingTask | undefined;
    void Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")])
      .then(async ([{ getDocument, GlobalWorkerOptions }, worker]) => {
        if (stopped) return;
        GlobalWorkerOptions.workerSrc = worker.default;
        task = getDocument({ url });
        const doc = await task.promise;
        if (!stopped) setPdf(doc);
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
      void task?.destroy();
    };
  }, [url]);

  useEffect(() => {
    if (!pdf) return;
    let stopped = false;
    let render: RenderTask | undefined;
    const target = canvas.current!;
    void pdf
      .getPage(number)
      .then(async (page) => {
        if (stopped) return;
        const width = Math.min(1600, target.parentElement!.clientWidth * 2);
        const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
        target.width = viewport.width;
        target.height = viewport.height;
        render = page.render({ canvas: target, viewport });
        await render.promise.finally(() => page.cleanup());
        if (!stopped) target.hidden = false;
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
      render?.cancel();
    };
  }, [pdf, number]);

  return (
    <>
      <canvas
        key={number}
        ref={canvas}
        hidden
        aria-hidden
        className="absolute inset-0 size-full"
        data-testid="proof-page"
        data-page={number}
      />
      {failed && (
        <p role="alert" className="rounded border bg-background p-2 text-sm">
          Showing the page preview. Download the PDF to check the print file.
        </p>
      )}
    </>
  );
}
