import { getSafeExternalUrl } from "./helpers.js";

export function getPdfLinkRect(viewport, rect) {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) {
    return null;
  }
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export async function resolvePdfDestination(pdf, destination) {
  const resolved = typeof destination === "string"
    ? await pdf.getDestination(destination)
    : destination;
  if (!Array.isArray(resolved) || resolved.length === 0) return null;
  const target = resolved[0];
  const index = Number.isInteger(target) ? target : await pdf.getPageIndex(target);
  return Number.isInteger(index) && index >= 0 && index < pdf.numPages ? index : null;
}

export function createPdfPreview(container, url, openEmailLink, {
  loadPdfJs = () => import("../vendor/pdfjs/pdf.mjs"),
} = {}) {
  let disposed = false;
  let loadingTask = null;
  let renderTask = null;
  let pendingPage = null;
  let navigationId = 0;
  const pages = [];
  const status = document.createElement("p");
  status.className = "attachment-preview-unavailable";
  status.textContent = "Loading PDF preview…";
  container.append(status);

  async function run() {
    try {
      const pdfjs = await loadPdfJs();
      if (disposed) return;
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.mjs", import.meta.url).href;
      loadingTask = pdfjs.getDocument({
        url,
        isEvalSupported: false,
        cMapUrl: new URL("../vendor/pdfjs/cmaps/", import.meta.url).href,
        cMapPacked: true,
        standardFontDataUrl: new URL("../vendor/pdfjs/standard_fonts/", import.meta.url).href,
      });
      const pdf = await loadingTask.promise;
      if (disposed) return;
      status.remove();
      for (let i = 0; i < pdf.numPages; i += 1) {
        const pageElement = document.createElement("div");
        pageElement.className = "pdf-preview-page";
        container.append(pageElement);
        pages.push(pageElement);
      }
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const page = await pdf.getPage(number);
        if (disposed) return;
        const base = page.getViewport({ scale: 1 });
        const available = Math.max(200, (container.clientWidth || 800) - 32);
        const scale = Math.min(1.5, available / base.width);
        const viewport = page.getViewport({ scale });
        const pageElement = pages[number - 1];
        pageElement.style.width = `${viewport.width}px`;
        pageElement.style.height = `${viewport.height}px`;
        if (pendingPage === number - 1) {
          pendingPage = null;
          pageElement.scrollIntoView({ block: "start" });
        }
        const canvas = document.createElement("canvas");
        const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        pageElement.append(canvas);
        renderTask = page.render({
          canvasContext: canvas.getContext("2d"), viewport,
          transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0],
        });
        await renderTask.promise;
        renderTask = null;
        if (disposed) return;
        const annotations = await page.getAnnotations({ intent: "display" });
        if (disposed) return;
        for (const annotation of annotations) {
          if (annotation.subtype !== "Link") continue;
          const rect = getPdfLinkRect(viewport, annotation.rect);
          const safeUrl = annotation.url ? getSafeExternalUrl(annotation.url) : null;
          if (!rect || (!safeUrl && !annotation.dest)) continue;
          const link = document.createElement("a");
          link.className = "pdf-preview-link";
          Object.assign(link.style, {
            left: `${rect.left}px`, top: `${rect.top}px`,
            width: `${rect.width}px`, height: `${rect.height}px`,
          });
          link.href = "#";
          link.setAttribute("aria-label", safeUrl ? `Open link: ${safeUrl}` : "Go to PDF page");
          link.addEventListener("click", (event) => {
            event.preventDefault();
            if (disposed) return;
            if (safeUrl) {
              openEmailLink(safeUrl);
            } else {
              const currentNavigation = ++navigationId;
              pendingPage = null;
              void resolvePdfDestination(pdf, annotation.dest).then((index) => {
                if (disposed || currentNavigation !== navigationId || index === null) return;
                if (!pages[index].style.height) pendingPage = index;
                else {
                  pendingPage = null;
                  pages[index].scrollIntoView({ block: "start" });
                }
              }).catch(() => {});
            }
          });
          pageElement.append(link);
        }
      }
    } catch (error) {
      if (disposed) return;
      console.error("Could not render PDF preview", error);
      container.replaceChildren(status);
      status.textContent = "Could not display this PDF. You can still download it.";
    }
  }

  void run();
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      renderTask?.cancel();
      if (loadingTask) void loadingTask.destroy().catch(() => {});
      container.replaceChildren();
    },
  };
}
