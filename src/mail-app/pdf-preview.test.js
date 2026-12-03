import test from "node:test";
import assert from "node:assert/strict";
import { createPdfPreview, getPdfLinkRect, resolvePdfDestination } from "./pdf-preview.js";

test("PDF link rectangles are normalized after viewport conversion", () => {
  const viewport = { convertToViewportRectangle: () => [30, 40, 10, 5] };
  assert.deepEqual(getPdfLinkRect(viewport, [0, 0, 1, 1]), {
    left: 10, top: 5, width: 20, height: 35,
  });
  assert.equal(getPdfLinkRect(viewport, [0, NaN, 1, 1]), null);
});

test("PDF destinations resolve named, indirect and page-index targets", async () => {
  const reference = { num: 7, gen: 0 };
  const pdf = {
    numPages: 3,
    getDestination: async (name) => name === "chapter" ? [reference, { name: "Fit" }] : null,
    getPageIndex: async (ref) => ref === reference ? 2 : -1,
  };
  assert.equal(await resolvePdfDestination(pdf, "chapter"), 2);
  assert.equal(await resolvePdfDestination(pdf, [1, { name: "Fit" }]), 1);
  assert.equal(await resolvePdfDestination(pdf, "missing"), null);
  assert.equal(await resolvePdfDestination(pdf, [3]), null);
});

function fakeElement(tagName) {
  return {
    tagName, style: {}, children: [], clientWidth: 832, listeners: {},
    append(child) { this.children.push(child); child.parent = this; },
    replaceChildren(...children) { this.children = children; },
    remove() { this.parent.children = this.parent.children.filter((child) => child !== this); },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    getContext() { return {}; },
    scrollIntoView() { this.scrolled = true; },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("renders PDF pages and routes link annotations", async (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: fakeElement };
  t.after(() => { globalThis.document = originalDocument; });
  const container = fakeElement("div");
  const opened = [];
  let destroyed = 0;
  const viewport = { width: 800, height: 1000, convertToViewportRectangle: (rect) => rect };
  const pdf = {
    numPages: 2,
    getPage: async (number) => ({
      getViewport: () => viewport,
      render: () => ({ promise: Promise.resolve(), cancel() {} }),
      getAnnotations: async () => number === 1 ? [
        { subtype: "Link", rect: [0, 0, 50, 20], url: "https://example.com/" },
        { subtype: "Link", rect: [0, 20, 50, 40], dest: "chapter" },
        { subtype: "Link", rect: [0, 40, 50, 60], url: "javascript:alert(1)" },
      ] : [],
    }),
    getDestination: async () => [1, { name: "Fit" }],
  };
  const pdfjs = {
    GlobalWorkerOptions: {},
    getDocument: () => ({ promise: Promise.resolve(pdf), destroy: async () => { destroyed++; } }),
  };
  const preview = createPdfPreview(container, "blob:test", (url) => opened.push(url), {
    loadPdfJs: async () => pdfjs,
  });
  await flush();
  assert.equal(container.children.length, 2);
  const [first, second] = container.children;
  assert.equal(first.children.length, 3);
  let prevented = false;
  first.children[1].listeners.click({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(opened, ["https://example.com/"]);
  first.children[2].listeners.click({ preventDefault() {} });
  await flush();
  assert.equal(second.scrolled, true);
  preview.dispose();
  assert.equal(destroyed, 1);
  assert.equal(container.children.length, 0);
});

test("disposing during rendering cancels work and prevents further DOM updates", async (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: fakeElement };
  t.after(() => { globalThis.document = originalDocument; });
  const container = fakeElement("div");
  let finishRender;
  let cancelled = 0;
  let destroyed = 0;
  let annotationsRequested = false;
  const viewport = { width: 800, height: 1000 };
  const pdf = {
    numPages: 1,
    getPage: async () => ({
      getViewport: () => viewport,
      render: () => ({ promise: new Promise((resolve) => { finishRender = resolve; }), cancel() { cancelled++; } }),
      getAnnotations: async () => { annotationsRequested = true; return []; },
    }),
  };
  const preview = createPdfPreview(container, "blob:test", () => {}, {
    loadPdfJs: async () => ({
      GlobalWorkerOptions: {},
      getDocument: () => ({ promise: Promise.resolve(pdf), destroy: async () => { destroyed++; } }),
    }),
  });
  await flush();
  preview.dispose();
  preview.dispose();
  finishRender();
  await flush();
  assert.equal(cancelled, 1);
  assert.equal(destroyed, 1);
  assert.equal(annotationsRequested, false);
  assert.equal(container.children.length, 0);
});
