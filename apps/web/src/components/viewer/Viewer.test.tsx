// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getByRole, getByText, queryByRole, queryByText, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Viewer, type ViewerItem } from "./Viewer";

const openPdf = vi.hoisted(() => vi.fn());
vi.mock("./pdf", () => ({ openPdf, PDF_PAGE_CAP: 50, PDF_LIMIT: 25 * 1024 * 1024 }));

const photo: ViewerItem = { url: "/api/media/download/one", name: "one.png", kind: "image" };
const second: ViewerItem = { url: "blob:two", name: "two.png", kind: "image", downloadUrl: "/files/two.png" };
const third: ViewerItem = { url: "blob:three", name: "three.png", kind: "image" };
const report: ViewerItem = { url: "/api/media/download/pdf", name: "report.pdf", kind: "pdf" };
let host: HTMLElement;
let dispose: (() => void) | undefined;
let onClose: ReturnType<typeof vi.fn>;

/** A 2000×1000 image in a 1000×800 stage: fit = min(952/2000, 696/1000) = 47.6%. */
function layout() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} });
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 2000 });
  Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, get: () => 1000 });
}
/** jsdom has no layout: stack PDF pages 900px apart (first at 8px) in an 800px-high scroller. */
function stackPages() {
  Object.defineProperty(HTMLElement.prototype, "offsetTop", {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains("viewer-page") ? 8 + Array.from(this.parentElement!.querySelectorAll(".viewer-page")).indexOf(this) * 900 : 0; },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return this.classList.contains("viewer-page") ? 884 : 0; } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 800 });
}
function open(items: ViewerItem[], extra: { index?: number; page?: number } = {}) {
  dispose = render(() => <Viewer items={items} onClose={onClose} {...extra} />, host);
}
const dialog = () => getByRole(document.body, "dialog");
const image = () => dialog().querySelector(".viewer-image") as HTMLImageElement;
const loaded = () => fireEvent.load(image());
const percent = () => dialog().querySelector("output")!.textContent;
const button = (name: string) => getByRole(dialog(), "button", { name }) as HTMLButtonElement;
const pdfOf = (pages: number, shown = pages) => ({
  pages: Array.from({ length: shown }, (): { w: number; h: number; unit?: number } => ({ w: 595, h: 842 })), totalPages: pages, render: vi.fn().mockResolvedValue(undefined), destroy: vi.fn(),
  text: vi.fn(async (index: number, container: HTMLElement) => { container.innerHTML = `<span>Pear harvest ${index + 1}</span><br>`; }),
});
const tick = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  onClose = vi.fn();
  layout();
  stackPages();
});
afterEach(() => { dispose?.(); dispose = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; document.body.style.overflow = ""; });

describe("dialog", () => {
  it("is a labelled modal dialog with focus on Close and labelled buttons", () => {
    open([photo]);
    expect(dialog().getAttribute("aria-modal")).toBe("true");
    expect(dialog().getAttribute("aria-label")).toBe("one.png");
    expect(document.activeElement).toBe(button("Close"));
    expect(button("Close").title).toBe("Close (Esc)");
    expect(button("Zoom in").title).toBe("Zoom in (+)");
    expect(button("Zoom out").title).toBe("Zoom out (−)");
    expect(button("Fit to screen").title).toBe("Fit to screen (0)");
    expect(getByRole(dialog(), "link", { name: "Download" }).getAttribute("href")).toBe("/api/media/download/one");
    expect(getByText(dialog(), "one.png").title).toBe("one.png");
  });

  it("uses downloadUrl for Download when given", () => {
    open([second]);
    expect(getByRole(dialog(), "link", { name: "Download" }).getAttribute("href")).toBe("/files/two.png");
  });

  it("locks body scroll while open and restores it, and focus, on close", () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    open([photo]);
    expect(document.body.style.overflow).toBe("hidden");
    dispose!(); dispose = undefined;
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(opener);
  });

  it("closes on Escape, on Close, and on the empty backdrop only", () => {
    open([photo]);
    loaded();
    fireEvent.click(image());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(dialog().querySelector(".viewer-stage")!);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(button("Close"));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("does not close when the click ends a drag", () => {
    open([photo]);
    loaded();
    const stage = dialog().querySelector(".viewer-stage")!;
    fireEvent.pointerDown(stage, { pointerId: 1, button: 0, clientX: 100, clientY: 100, pointerType: "mouse" });
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 140, clientY: 100, pointerType: "mouse" });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 140, clientY: 100, pointerType: "mouse" });
    fireEvent.click(stage);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps focus inside the viewer after a click or drag on the content, and Esc restores the opener", async () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    open([photo, second]);
    loaded();
    const content = dialog().querySelector(".viewer-stage") as HTMLElement;
    for (const target of [content, image()]) {
      (document.activeElement as HTMLElement).blur();
      fireEvent.pointerDown(content, { pointerId: 1, button: 0, clientX: 100, clientY: 100, pointerType: "mouse" });
      fireEvent.mouseDown(target);
      fireEvent.pointerMove(content, { pointerId: 1, clientX: 140, clientY: 100, pointerType: "mouse" });
      fireEvent.pointerUp(content, { pointerId: 1, clientX: 140, clientY: 100, pointerType: "mouse" });
      fireEvent.mouseUp(target);
      await tick();
      expect(dialog().contains(document.activeElement)).toBe(true);
    }
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    dispose?.(); dispose = undefined;
    expect(document.activeElement).toBe(opener);
  });

  it("keeps Tab inside the viewer, even after focus was lost to a click on the content", () => {
    open([photo, second]);
    loaded();
    button("Close").blur();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(dialog().contains(document.activeElement)).toBe(true);
    const order: Element[] = [];
    for (let i = 0; i < 8; i++) { fireEvent.keyDown(window, { key: "Tab" }); order.push(document.activeElement!); }
    expect(order.every((element) => dialog().contains(element))).toBe(true);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(dialog().contains(document.activeElement)).toBe(true);
  });
});

describe("several items", () => {
  it("shows n / N and walks with arrows and keys, disabled at the ends", () => {
    open([photo, second, third]);
    expect(getByText(dialog(), "1 / 3")).toBeTruthy();
    expect(button("Previous").disabled).toBe(true);
    fireEvent.click(button("Next"));
    expect(getByText(dialog(), "2 / 3")).toBeTruthy();
    expect(dialog().getAttribute("aria-label")).toBe("two.png");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(getByText(dialog(), "3 / 3")).toBeTruthy();
    expect(button("Next").disabled).toBe(true);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(getByText(dialog(), "3 / 3")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(getByText(dialog(), "2 / 3")).toBeTruthy();
  });

  it("opens on the requested index", () => {
    open([photo, second, third], { index: 2 });
    expect(dialog().getAttribute("aria-label")).toBe("three.png");
  });

  it("has no arrows or counter for a single image, and ignores arrow keys", () => {
    open([photo]);
    expect(queryByRole(dialog(), "button", { name: "Next" })).toBeNull();
    expect(dialog().querySelector(".viewer-count")!.textContent).toBe("");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(dialog().getAttribute("aria-label")).toBe("one.png");
  });

  it("moves previous/next into the zoom pill on a phone", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    open([photo, second]);
    const pill = getByRole(dialog(), "toolbar", { name: "Zoom" });
    expect(within(pill).getByRole("button", { name: "Previous" })).toBeTruthy();
    expect(within(pill).getByRole("button", { name: "Next" })).toBeTruthy();
    expect(dialog().querySelector(".viewer-nav")).toBeNull();
  });
});

describe("image zoom", () => {
  it("starts fitted: no upscale, Fit disabled", () => {
    open([photo]);
    loaded();
    expect(percent()).toBe("48%");
    expect(button("Fit to screen").disabled).toBe(true);
    expect(button("Zoom out").disabled).toBe(true);
  });

  it("is disabled while loading and shows Loading…", () => {
    open([photo]);
    expect(getByText(dialog(), "Loading…")).toBeTruthy();
    expect(button("Zoom in").disabled).toBe(true);
    loaded();
    expect(queryByText(dialog(), "Loading…")).toBeNull();
    expect(button("Zoom in").disabled).toBe(false);
  });

  it("shows a failure with Download and a disabled pill", () => {
    open([photo]);
    fireEvent.error(image());
    expect(getByText(dialog(), "Couldn't load this file.")).toBeTruthy();
    expect(getByRole(dialog(), "link", { name: "Download file" }).getAttribute("href")).toBe("/api/media/download/one");
    expect(button("Zoom in").disabled).toBe(true);
    expect(button("Fit to screen").disabled).toBe(true);
  });

  it("steps through the zoom table with + = − and returns to fit with 0", () => {
    open([photo]);
    loaded();
    fireEvent.keyDown(window, { key: "+" });
    expect(percent()).toBe("50%");
    fireEvent.keyDown(window, { key: "=" });
    expect(percent()).toBe("67%");
    fireEvent.keyDown(window, { key: "-" });
    expect(percent()).toBe("50%");
    expect(button("Fit to screen").disabled).toBe(false);
    fireEvent.keyDown(window, { key: "0" });
    expect(percent()).toBe("48%");
    expect(button("Fit to screen").disabled).toBe(true);
  });

  it("stops at 800% and disables Zoom in", () => {
    open([photo]);
    loaded();
    for (let i = 0; i < 20; i++) fireEvent.click(button("Zoom in"));
    expect(percent()).toBe("800%");
    expect(button("Zoom in").disabled).toBe(true);
  });

  it("toggles between fit and max(2×fit, 100%) on a click, around the pointer", () => {
    open([photo]);
    loaded();
    const stage = dialog().querySelector(".viewer-stage")!;
    const click = (x: number) => {
      fireEvent.pointerDown(image(), { pointerId: 1, button: 0, clientX: x, clientY: 400, pointerType: "mouse" });
      fireEvent.pointerUp(stage, { pointerId: 1, clientX: x, clientY: 400, pointerType: "mouse" });
    };
    click(600); // 100px right of the stage centre
    expect(percent()).toBe("100%");
    // Zoom 47.6% → 100% (×2.1008) keeping the point at +100: 100 − 100 × 2.1008 = −110.08 (allowed ±500).
    const offset = Number(image().style.transform.match(/translate\(([-\d.]+)px, 0px\) scale\(1\)/)![1]);
    expect(offset).toBeCloseTo(-110.08, 1);
    click(600);
    expect(percent()).toBe("48%");
  });

  it("pans by drag, clamped to the stage edge, and never zooms on a drag", () => {
    open([photo]);
    loaded();
    fireEvent.click(button("Zoom in")); fireEvent.click(button("Zoom in")); fireEvent.click(button("Zoom in")); // 48 → 50 → 67 → 75
    fireEvent.keyDown(window, { key: "+" }); fireEvent.keyDown(window, { key: "+" }); // 100 → 150
    expect(percent()).toBe("150%");
    const stage = dialog().querySelector(".viewer-stage")!;
    fireEvent.pointerDown(image(), { pointerId: 1, button: 0, clientX: 500, clientY: 400, pointerType: "mouse" });
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 5000, clientY: 400, pointerType: "mouse" });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 5000, clientY: 400, pointerType: "mouse" });
    expect(percent()).toBe("150%");
    // 150% of 2000 = 3000 wide in a 1000 stage: the offset stops at (3000-1000)/2.
    expect(image().style.transform).toContain("translate(1000px, 0px)");
  });

  it("zooms around the pointer on Ctrl+wheel and ignores a plain wheel at fit", () => {
    open([photo]);
    loaded();
    const stage = dialog().querySelector(".viewer-stage")!;
    fireEvent.wheel(stage, { deltaY: 100 });
    expect(percent()).toBe("48%");
    fireEvent.wheel(stage, { deltaY: -100, ctrlKey: true, clientX: 500, clientY: 400 });
    // 47.6% × e^1 = 129%
    expect(percent()).toBe("129%");
  });

  it("swipes to the next item at fit on touch, not when zoomed", () => {
    open([photo, second]);
    loaded();
    const stage = dialog().querySelector(".viewer-stage")!;
    fireEvent.pointerDown(stage, { pointerId: 1, button: 0, clientX: 300, clientY: 400, pointerType: "touch" });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 200, clientY: 400, pointerType: "touch" });
    expect(dialog().getAttribute("aria-label")).toBe("two.png");
  });

  it("does not animate zoom under reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    open([photo]);
    loaded();
    fireEvent.keyDown(window, { key: "+" });
    expect(image().style.transition).toBe("none");
  });

  it("animates a step otherwise", () => {
    open([photo]);
    loaded();
    fireEvent.keyDown(window, { key: "+" });
    expect(image().style.transition).toContain("180ms");
  });
});

describe("pdf", () => {
  it("shows Page N of M with the item counter, and fits at 100% in a wide stage", async () => {
    openPdf.mockResolvedValue(pdfOf(8));
    open([photo, report], { index: 1 });
    await vi.waitFor(() => expect(getByText(dialog(), "2 / 2 · Page 1 of 8")).toBeTruthy());
    expect(percent()).toBe("100%");
    expect(getAllPages()).toHaveLength(8);
    expect(openPdf.mock.calls[0][0]).toBe("/api/media/download/pdf");
  });

  it("opens on the requested page and follows the scroll", async () => {
    openPdf.mockResolvedValue(pdfOf(8));
    open([report], { page: 3 });
    // Scrolled to page 3: top 1808 − 24 = 1784; the viewport middle (2184) is inside page 3.
    await vi.waitFor(() => expect(getByText(dialog(), "Page 3 of 8")).toBeTruthy());
    const scroller = dialog().querySelector(".viewer-pages")!;
    expect(scroller.scrollTop).toBe(1784);
    scroller.scrollTop = 4000; // middle 4400: page 5 starts at 3608, page 6 at 4508
    fireEvent.scroll(scroller);
    expect(getByText(dialog(), "Page 5 of 8")).toBeTruthy();
  });

  it("swipes to the next item from a fitted PDF on touch, but not when mostly vertical", async () => {
    openPdf.mockResolvedValue(pdfOf(3));
    open([report, second]);
    await vi.waitFor(() => expect(getByText(dialog(), "1 / 2 · Page 1 of 3")).toBeTruthy());
    const stage = dialog().querySelector(".viewer-stage")!;
    fireEvent.pointerDown(stage, { pointerId: 1, button: 0, clientX: 300, clientY: 200, pointerType: "touch" });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 260, clientY: 500, pointerType: "touch" });
    expect(dialog().getAttribute("aria-label")).toBe("report.pdf");
    fireEvent.pointerDown(stage, { pointerId: 2, button: 0, clientX: 300, clientY: 400, pointerType: "touch" });
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 200, clientY: 410, pointerType: "touch" });
    fireEvent.pointerCancel(stage, { pointerId: 2, clientX: 200, clientY: 410, pointerType: "touch" });
    expect(dialog().getAttribute("aria-label")).toBe("two.png");
  });

  it("switches to the overview grid and counts pages once two fit side by side", async () => {
    openPdf.mockResolvedValue(pdfOf(8));
    open([report]);
    await vi.waitFor(() => expect(getByText(dialog(), "Page 1 of 8")).toBeTruthy());
    for (const expected of ["75%", "67%", "50%"]) { fireEvent.keyDown(window, { key: "-" }); expect(percent()).toBe(expected); }
    // two 397px pages + 16px gap = 810 <= 952
    expect(getByText(dialog(), "8 pages")).toBeTruthy();
    expect(dialog().querySelector(".viewer-pages")!.classList.contains("is-overview")).toBe(true);
    fireEvent.keyDown(window, { key: "0" });
    expect(percent()).toBe("100%");
    expect(getByText(dialog(), "Page 1 of 8")).toBeTruthy();
  });

  it("can zoom out to 25% and in to 800%", async () => {
    openPdf.mockResolvedValue(pdfOf(2));
    open([report]);
    await vi.waitFor(() => expect(percent()).toBe("100%"));
    for (let i = 0; i < 10; i++) fireEvent.keyDown(window, { key: "-" });
    expect(percent()).toBe("25%");
    expect(button("Zoom out").disabled).toBe(true);
    for (let i = 0; i < 20; i++) fireEvent.keyDown(window, { key: "+" });
    expect(percent()).toBe("800%");
  });

  it("keeps the 50-page cap with its note", async () => {
    openPdf.mockResolvedValue(pdfOf(80, 50));
    open([report]);
    await vi.waitFor(() => expect(getByText(dialog(), "Page 1 of 50")).toBeTruthy());
    expect(getByText(dialog(), "Showing the first 50 of 80 pages. Download the file for all pages.")).toBeTruthy();
  });

  it("re-renders pages at zoom × devicePixelRatio, debounced", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const pdf = pdfOf(1);
    openPdf.mockResolvedValue(pdf);
    open([report]);
    await vi.waitFor(() => expect(pdf.render).toHaveBeenCalled());
    // 794px at 100% × dpr 2
    expect(pdf.render.mock.calls.at(-1)![2]).toBe(1588);
    for (let i = 0; i < 3; i++) fireEvent.keyDown(window, { key: "+" }); // 150, 200, 300
    expect(percent()).toBe("300%");
    await vi.waitFor(() => expect(pdf.render.mock.calls.at(-1)![2]).toBe(4764)); // 794 × 3 × 2
  });

  it("shows the failure state when the file cannot be loaded", async () => {
    openPdf.mockRejectedValue(new Error("PDF too large"));
    open([report]);
    await vi.waitFor(() => expect(getByText(dialog(), "Couldn't load this file.")).toBeTruthy());
    expect(button("Zoom in").disabled).toBe(true);
  });

  it("closes on a click on the empty area around the pages, but not on a page", async () => {
    openPdf.mockResolvedValue(pdfOf(2));
    open([report]);
    await vi.waitFor(() => expect(getAllPages()).toHaveLength(2));
    const stage = dialog().querySelector(".viewer-stage")!;
    // A mouse press captures the pointer, so the click that follows lands on the stage itself.
    fireEvent.pointerDown(stage, { pointerId: 1, button: 0, clientX: 5, clientY: 5, pointerType: "mouse" });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 5, clientY: 5, pointerType: "mouse" });
    fireEvent.click(stage);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(getAllPages()[0], { pointerId: 2, button: 0, clientX: 300, clientY: 300, pointerType: "mouse" });
    fireEvent.pointerUp(getAllPages()[0], { pointerId: 2, clientX: 300, clientY: 300, pointerType: "mouse" });
    fireEvent.click(stage);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes the document when the viewer closes", async () => {
    const pdf = pdfOf(2);
    openPdf.mockResolvedValue(pdf);
    open([report]);
    await vi.waitFor(() => expect(getAllPages()).toHaveLength(2));
    await tick();
    dispose!(); dispose = undefined;
    expect(pdf.destroy).toHaveBeenCalled();
  });
});

describe("pdf text", () => {
  async function openText(pdf = pdfOf(2)) {
    openPdf.mockResolvedValue(pdf);
    open([report]);
    await vi.waitFor(() => expect(within(dialog()).getByText("Pear harvest 1")).toBeTruthy());
    return pdf;
  }
  const words = () => within(dialog()).getByText("Pear harvest 1");
  const stage = () => dialog().querySelector(".viewer-stage") as HTMLElement;
  const emptySpot = () => getAllPages()[0] as HTMLElement;
  const select = (node: Node) => getSelection()!.selectAllChildren(node);
  /** A mouse gesture: press on `target`, move by `dx`, release. The capture sends the rest to the stage. */
  function mouse(target: Element, dx = 0) {
    fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: 300, clientY: 300, pointerType: "mouse" });
    if (dx) fireEvent.pointerMove(stage(), { pointerId: 1, clientX: 300 + dx, clientY: 300, pointerType: "mouse" });
    fireEvent.pointerUp(stage(), { pointerId: 1, clientX: 300 + dx, clientY: 300, pointerType: "mouse" });
  }
  afterEach(() => getSelection()!.removeAllRanges());

  it("puts the page's text over the page, which stops being just an image", async () => {
    await openText();
    const page = within(dialog()).getByRole("group", { name: "Page 1 of 2" });
    expect(page.contains(words())).toBe(true);
    expect(page.querySelector("canvas")).toBeTruthy();
  });

  it("scales the text with the page and keeps it, and the selection, through a zoom", async () => {
    const pdf = await openText();
    const span = words();
    select(span);
    const page = getAllPages()[0] as HTMLElement;
    // 794px shown / 595px at scale 1
    expect(Number(page.style.getPropertyValue("--total-scale-factor"))).toBeCloseTo(794 / 595, 4);
    fireEvent.keyDown(window, { key: "+" });
    expect(Number(page.style.getPropertyValue("--total-scale-factor"))).toBeCloseTo(1191 / 595, 4);
    await vi.waitFor(() => expect(pdf.render.mock.calls.at(-1)![2]).toBe(1191));
    await tick();
    expect(words()).toBe(span);
    expect(String(getSelection())).toBe("Pear harvest 1");
  });

  it("scales the text of a page with a larger user unit to the shown page", async () => {
    // A /UserUnit 2 page of 300 raw units is 600 wide at scale 1.
    await openText({ ...pdfOf(1), pages: [{ w: 600, h: 800, unit: 2 }] });
    const page = getAllPages()[0] as HTMLElement;
    expect(Number(page.style.getPropertyValue("--total-scale-factor")) * 300).toBeCloseTo(794, 4);
  });

  it("releases a far page's text once the selection moves to another page", async () => {
    await openText(pdfOf(8));
    select(words());
    const scroller = dialog().querySelector(".viewer-pages")!;
    scroller.scrollTop = 5000;
    fireEvent.scroll(scroller);
    await vi.waitFor(() => expect(within(dialog()).getByText("Pear harvest 7")).toBeTruthy());
    select(within(dialog()).getByText("Pear harvest 7"));
    await vi.waitFor(() => expect(queryByText(dialog(), "Pear harvest 1")).toBeNull());
  });

  it("releases a far page's text once a click clears its selection", async () => {
    await openText(pdfOf(8));
    select(words());
    const scroller = dialog().querySelector(".viewer-pages")!;
    scroller.scrollTop = 5000;
    fireEvent.scroll(scroller);
    await vi.waitFor(() => expect(within(dialog()).getByText("Pear harvest 7")).toBeTruthy());
    mouse(getAllPages()[6]!);
    await vi.waitFor(() => expect(queryByText(dialog(), "Pear harvest 1")).toBeNull());
  });

  it("keeps a page as a picture when its text fails to load", async () => {
    const pdf = pdfOf(1);
    pdf.text.mockRejectedValue(new Error("no text"));
    openPdf.mockResolvedValue(pdf);
    open([report]);
    await vi.waitFor(() => expect(dialog().querySelector("canvas")).toBeTruthy());
    await tick();
    expect(within(dialog()).getByRole("img", { name: "Page 1 of 1" })).toBeTruthy();
    expect(queryByText(dialog(), "Couldn't load this file.")).toBeNull();
  });

  it("leaves a scanned page, with no words, as it was", async () => {
    const pdf = pdfOf(1);
    pdf.text.mockImplementation(async () => {});
    openPdf.mockResolvedValue(pdf);
    open([report]);
    await vi.waitFor(() => expect(pdf.text).toHaveBeenCalled());
    await tick();
    expect(within(dialog()).getByRole("img", { name: "Page 1 of 1" }).children).toHaveLength(1);
  });

  it("releases far pages with their text, except a page the selection touches", async () => {
    const pdf = pdfOf(8);
    openPdf.mockResolvedValue(pdf);
    open([report]);
    await vi.waitFor(() => expect(within(dialog()).getByText("Pear harvest 2")).toBeTruthy());
    select(words());
    const scroller = dialog().querySelector(".viewer-pages")!;
    scroller.scrollTop = 5000;
    fireEvent.scroll(scroller);
    await vi.waitFor(() => expect(within(dialog()).getByText("Pear harvest 7")).toBeTruthy());
    expect(words()).toBeTruthy();
    expect(queryByText(dialog(), "Pear harvest 2")).toBeNull();
    expect(getAllPages()[1]!.getAttribute("role")).toBe("img");
    expect(String(getSelection())).toBe("Pear harvest 1");
  });

  it("leaves a press and drag on text to the browser: no pan, no zoom, no close", async () => {
    await openText();
    const scroller = dialog().querySelector(".viewer-pages")!;
    const capture = vi.fn();
    stage().setPointerCapture = capture;
    scroller.scrollTop = 100;
    mouse(words(), -40);
    expect(scroller.scrollTop).toBe(100);
    expect(scroller.scrollLeft).toBe(0);
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(stage()); // the drag ended beside the page
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not zoom on a click or double-click on text", async () => {
    await openText();
    mouse(words());
    mouse(words());
    expect(percent()).toBe("100%");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("zooms on a click on the page beside the text", async () => {
    await openText();
    mouse(emptySpot());
    expect(percent()).toBe("200%");
  });

  it("only clears the selection on a page click while text is selected", async () => {
    await openText();
    select(words());
    mouse(emptySpot());
    expect(percent()).toBe("100%");
    expect(String(getSelection())).toBe("");
    fireEvent.click(stage());
    expect(onClose).not.toHaveBeenCalled();
    mouse(emptySpot());
    expect(percent()).toBe("200%");
  });

  it("pans on a drag that does not start on text", async () => {
    await openText();
    const scroller = dialog().querySelector(".viewer-pages")!;
    scroller.scrollTop = 100;
    mouse(emptySpot(), -40);
    expect(scroller.scrollLeft).toBe(40);
    expect(percent()).toBe("100%");
  });

  it("keeps the selection and the native menu on a right-click", async () => {
    await openText();
    select(words());
    fireEvent.pointerDown(words(), { pointerId: 1, button: 2, clientX: 300, clientY: 300, pointerType: "mouse" });
    fireEvent.mouseDown(words(), { button: 2 });
    expect(fireEvent.contextMenu(words())).toBe(true);
    await tick();
    expect(String(getSelection())).toBe("Pear harvest 1");
    expect(percent()).toBe("100%");
  });
});

const getAllPages = () => Array.from(dialog().querySelectorAll(".viewer-page"));
