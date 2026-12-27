/** Hides pdf.js: loads it lazily, so the web app only pays for it when a PDF is opened. */
export const PDF_LIMIT = 25 * 1024 * 1024;
export const PDF_PAGE_CAP = 50;

export type PdfDocument = {
  /** Size of each shown page at scale 1 (at most PDF_PAGE_CAP pages). */
  pages: { w: number; h: number; unit?: number }[];
  totalPages: number;
  /** Draws page `index` (0-based) so that its width is `pixelWidth` device pixels. */
  render(index: number, canvas: HTMLCanvasElement, pixelWidth: number): Promise<void>;
  /** Fills `container` with the selectable text of page `index`, sized by the CSS variable `--total-scale-factor`. */
  text(index: number, container: HTMLElement): Promise<void>;
  destroy(): void;
};

export async function openPdf(url: string, signal: AbortSignal): Promise<PdfDocument> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("PDF request failed (" + response.status + ")");
  const declared = Number(response.headers.get("content-length"));
  if (declared > PDF_LIMIT) throw new Error("PDF too large");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > PDF_LIMIT) throw new Error("PDF too large");
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  signal.throwIfAborted();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const pages: PdfDocument["pages"] = [];
  for (let number = 1; number <= Math.min(PDF_PAGE_CAP, doc.numPages); number++) {
    const viewport = (await doc.getPage(number)).getViewport({ scale: 1 });
    pages.push({ w: viewport.width, h: viewport.height, unit: viewport.userUnit });
  }
  return {
    pages,
    totalPages: doc.numPages,
    async render(index, canvas, pixelWidth) {
      const page = await doc.getPage(index + 1);
      const viewport = page.getViewport({ scale: pixelWidth / page.getViewport({ scale: 1 }).width });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
    },
    async text(index, container) {
      const page = await doc.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1 });
      await new pdfjs.TextLayer({ textContentSource: await page.getTextContent(), container, viewport }).render();
    },
    destroy() { void doc.destroy(); },
  };
}
