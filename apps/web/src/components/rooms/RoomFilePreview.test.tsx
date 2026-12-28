// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findByRole, findByText, findByTitle, fireEvent, getAllByRole, getByRole, queryByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import type { ChatProjectFile } from "../../api/chat-projects";
import { openPdf } from "../viewer/pdf";
import { RoomFilePanel } from "./RoomFilePreview";

vi.mock("../viewer/pdf", () => ({ openPdf: vi.fn(() => new Promise(() => {})), PDF_PAGE_CAP: 50, PDF_LIMIT: 25 * 1024 * 1024 }));

const room = { id: "room 1" };
const href = "/api/rooms/room%201/files/file%201";
const added = Date.UTC(2020, 0, 15, 12);
let dispose: (() => void) | undefined;
let host: HTMLElement;
let onClose: ReturnType<typeof vi.fn>;
let fetched: ReturnType<typeof vi.fn>;
let created: Blob[];
let revoked: string[];

const file = (name: string, extra: Partial<ChatProjectFile> = {}): ChatProjectFile =>
  ({ id: "file 1", name, size: 2048, mimeType: "application/octet-stream", createdAt: added, ...extra });

function open(target: ChatProjectFile, body: BlobPart = "bytes", init: ResponseInit = {}) {
  fetched.mockResolvedValue(new Response(body, init));
  dispose = render(() => <RoomFilePanel room={room} file={target} onClose={onClose} />, host);
}
const panel = () => host;
const viewer = () => getByRole(document.body, "dialog");
const zoom = async (name: string) => fireEvent.click(await findByRole(host, "button", { name: `Open ${name}` }));
const fixture = (name: string) => new Uint8Array(readFileSync(new NodeURL(`./fixtures/${name}`, import.meta.url)));

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  onClose = vi.fn();
  fetched = vi.fn();
  created = [];
  revoked = [];
  vi.stubGlobal("fetch", fetched);
  URL.createObjectURL = (blob: Blob | MediaSource) => { created.push(blob as Blob); return "blob:preview-" + created.length; };
  URL.revokeObjectURL = (url: string) => { revoked.push(url); };
});
afterEach(() => { dispose?.(); dispose = undefined; vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("shows an image in the panel and zooms it on click, with the room file as its download", async () => {
  open(file("photo.png", { mimeType: "image/png" }), new Uint8Array([137, 80, 78, 71]));
  await zoom("photo.png");
  expect(viewer().querySelector<HTMLImageElement>(".viewer-image")?.src).toBe("blob:preview-1");
  expect(fetched.mock.calls[0]![0]).toBe(href);
  expect(fetched.mock.calls[0]![1]).toMatchObject({ credentials: "include" });
  const download = getByRole(panel(), "link", { name: "Download" });
  expect(download.getAttribute("href")).toBe(href);
  expect(download.getAttribute("download")).toBe("photo.png");
  fireEvent.click(getByRole(panel(), "button", { name: "Close file preview" }));
  expect(onClose).toHaveBeenCalledOnce();
});

const inPage = () => vi.waitFor(() => { const body = panel().querySelector<HTMLElement>(".room-file-document"); expect(body).toBeTruthy(); return body!; });

it("renders Markdown in the panel, with raw HTML shown as text and images as their text", async () => {
  open(file("notes.md"), "# Plan\n\nSome **bold** words <script>window.hacked = true</script>\n\n[site](https://example.com) ![tracker](https://example.com/pixel.png)");
  const body = await inPage();
  expect(panel().querySelector("iframe")).toBeNull();
  expect(body.querySelector("h1")?.textContent).toBe("Plan");
  expect(body.querySelector("strong")?.textContent).toBe("bold");
  expect(body.querySelector("script, style, img, [src]")).toBeNull();
  expect(body.textContent).toContain("<script>window.hacked = true</script>");
  expect(body.textContent).toContain("tracker");
  const link = getByRole(body, "link", { name: "site" });
  expect(link.getAttribute("href")).toBe("https://example.com");
  expect(link.getAttribute("target")).toBe("_blank");
  expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
});

it("shows a text file as plain text, never as markup", async () => {
  const text = "line one\n<script>window.hacked = true</script>\n<b>not bold</b> café";
  open(file("log.txt", { mimeType: "text/plain" }), new TextEncoder().encode(text));
  const pre = await findByText(panel(), /line one/);
  expect(pre.tagName).toBe("PRE");
  expect(pre.textContent).toBe(text);
  expect(pre.children).toHaveLength(0);
  expect(document.querySelector("script")).toBeNull();
  expect(panel().querySelector("b")).toBeNull();
});

it.each([["report.doc", "Document"], ["sheet.xls", "Spreadsheet"]])("describes %s without showing it", (name, label) => {
  open(file(name, { size: 2048 }));
  expect(panel().querySelector(".room-file-pane h2")?.textContent).toBe(name);
  expect(panel().textContent).toContain(label);
  expect(panel().textContent).toContain("2.0 KB");
  expect(panel().textContent).toMatch(/Added\s*\S.*Jan 15, 2020/);
  expect(getByRole(panel(), "link", { name: "Download" }).getAttribute("href")).toBe(href);
  expect(queryByRole(panel(), "img")).toBeNull();
  expect(panel().querySelector("iframe, pre")).toBeNull();
  expect(fetched).toHaveBeenCalledOnce();
});

it("renders a Word document at the size cap in the panel, with embedded images and inert links", async () => {
  open(file("quarterly-plan.docx", { size: 5 * 1024 * 1024 }), fixture("quarterly-plan.docx"));
  const body = await inPage();
  expect(panel().querySelector("iframe")).toBeNull();
  expect(body.querySelector("h1")?.textContent).toBe("Quarterly plan");
  expect(body.querySelector("strong")?.textContent).toBe("Bold plan");
  expect(body.querySelector("em")?.textContent).toBe("Italic note");
  expect(body.querySelector("ul li")?.textContent).toBe("Review samples");
  expect(body.querySelector("ol li")?.textContent).toBe("Send draft");
  expect(body.querySelector("td")?.textContent).toBe("Widget A");
  expect(body.querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  expect(body.querySelector("a")?.textContent).toBe("Draft link");
  expect(body.querySelector("[href], [style], [class], [id], script, style")).toBeNull();
  expect(body.textContent).toContain("<script>example</script>");
  expect(fetched).toHaveBeenCalledOnce();
});

it("previews a workbook at the size cap with selectable sheets and plain cell text", async () => {
  open(file("stock.xlsx", { size: 5 * 1024 * 1024 }), fixture("stock.xlsx"));
  const markup = "<b>x</b><script>example</script>";
  const cell = await findByText(panel(), markup);
  expect(cell.tagName).toBe("TD");
  expect(cell.childElementCount).toBe(0);
  const stock = getByRole(panel(), "tab", { name: "Stock", selected: true });
  const orders = getByRole(panel(), "tab", { name: "Orders", selected: false });
  const empty = getByRole(panel(), "tab", { name: "Empty", selected: false });
  expect(getByRole(panel(), "row", { name: "1 Widget A 17.25 TRUE 2026-02-03 2026-02-04 08:15 " + markup })).toBeTruthy();

  fireEvent.click(orders);
  expect(getByRole(panel(), "tab", { name: "Orders", selected: true })).toBe(orders);
  expect(getByRole(panel(), "cell", { name: "Widget B" })).toBeTruthy();
  expect(getByRole(panel(), "cell", { name: "FALSE" })).toBeTruthy();
  expect(queryByRole(panel(), "cell", { name: "Widget A" })).toBeNull();
  fireEvent.click(empty);
  expect(await findByText(panel(), "This sheet is empty.")).toBeTruthy();
  expect(getByRole(panel(), "tab", { name: "Stock", selected: false })).toBe(stock);
  expect(fetched).toHaveBeenCalledOnce();
});

it("caps a single-sheet workbook at row 500 and column AX", async () => {
  open(file("inventory.xlsx"), fixture("inventory.xlsx"));
  const last = await findByText(panel(), "Last visible");
  const table = getByRole(panel(), "table", { name: "Inventory" }) as HTMLTableElement;
  expect(queryByRole(panel(), "tablist")).toBeNull();
  expect(panel().textContent).toContain("Showing first 500 rows and 50 columns — download for full file");
  expect(table.tBodies[0]?.rows).toHaveLength(500);
  expect(table.tHead?.rows[0]?.cells).toHaveLength(51); // The corner precedes 50 spreadsheet columns.
  expect(table.tHead?.rows[0]?.cells[50]?.textContent).toBe("AX");
  expect(last.parentElement?.firstElementChild?.textContent).toBe("500");
  expect(table.textContent).not.toContain("Hidden row");
  expect(table.textContent).not.toContain("Hidden column");
});

it.each([
  ["photo.png", 10 * 1024 * 1024], ["paper.pdf", 10 * 1024 * 1024], ["notes.md", 1024 * 1024], ["log.txt", 1024 * 1024],
  ["plan.docx", 5 * 1024 * 1024], ["stock.xlsx", 5 * 1024 * 1024],
  ["page.html", 5 * 1024 * 1024], ["data.csv", 5 * 1024 * 1024],
])("says %s is too large to preview above %i bytes, without showing it", (name, cap) => {
  open(file(name, { size: cap + 1 }));
  expect(panel().textContent).toContain("Too large to preview");
  expect(getByRole(panel(), "link", { name: "Download" }).getAttribute("href")).toBe(href);
  expect(panel().querySelector("img, iframe, pre")).toBeNull();
});

it("still previews a file exactly at the cap", async () => {
  open(file("notes.md", { size: 1024 * 1024 }), "# Fits");
  await inPage();
  expect(fetched).toHaveBeenCalledOnce();
});

it("shows the same error when the request fails outright", async () => {
  fetched.mockRejectedValue(new TypeError("network"));
  dispose = render(() => <RoomFilePanel room={room} file={file("log.txt")} onClose={onClose} />, host);
  expect(await findByText(panel(), "Could not load the preview.")).toBeTruthy();
});

it.each([
  ["plan.docx", "corrupt bytes"], ["stock.xlsx", "corrupt bytes"],
  ["plan.docx", fixture("stock.xlsx")], ["stock.xlsx", fixture("quarterly-plan.docx")],
] as const)("offers Download when %s contains invalid bytes", async (name, bytes) => {
  open(file(name), bytes);
  expect(await findByText(panel(), "Could not load the preview.")).toBeTruthy();
  expect(getByRole(panel(), "link", { name: "Download" }).getAttribute("href")).toBe(href);
});

it.each([
  ["\uFEFFName,Address,Notes\nAda,\"12 First St, Paris\",<b>x</b>\nBob"],
  ["\uFEFFName;Address;Notes\nAda;12 First St, Paris;<b>x</b>\nBob"],
])("shows CSV as a rectangular sheet with plain cell text", async (source) => {
  open(file("data.csv"), source);
  await findByText(panel(), "12 First St, Paris");
  const table = getByRole(panel(), "table", { name: "data.csv" });
  const rows = getAllByRole(table, "row");
  expect(getAllByRole(rows[1]!, "cell").map((cell) => cell.textContent)).toEqual(["Name", "Address", "Notes"]);
  expect(getAllByRole(rows[2]!, "cell").map((cell) => cell.textContent)).toEqual(["Ada", "12 First St, Paris", "<b>x</b>"]);
  expect(getAllByRole(rows[3]!, "cell").map((cell) => cell.textContent)).toEqual(["Bob", "", ""]);
  expect(table.querySelector("b")).toBeNull();
  expect(queryByRole(panel(), "tablist")).toBeNull();
});

it("shows the empty sheet message for an empty CSV", async () => {
  open(file("empty.csv"), "");
  await findByText(panel(), "This sheet is empty.");
  expect(queryByRole(panel(), "table")).toBeNull();
});

it("caps the CSV grid at row 500 and column AX even when the first row is short", async () => {
  const wideRow = ["Wide", ...Array<string>(49).fill("Shown"), "Hidden column"].join(",");
  const rows = ["First,Value", wideRow, ...Array<string>(497).fill("Next"), "Last visible", "Hidden row"];
  open(file("large.csv"), rows.join("\n"));
  const note = await findByText(panel(), "Showing first 500 rows and 50 columns — download for full file");
  expect(note).toBeTruthy();
  const table = getByRole(panel(), "table", { name: "large.csv" }) as HTMLTableElement;
  expect(table.tBodies[0]?.rows).toHaveLength(500);
  expect(getAllByRole(table, "columnheader")).toHaveLength(50);
  expect(getByRole(table, "columnheader", { name: "AX" })).toBeTruthy();
  expect(table.tBodies[0]?.rows[499]?.textContent).toBe("500Last visible");
  expect(table.textContent).not.toContain("Hidden");
});

it("opens a PDF in the viewer, from a PDF blob", async () => {
  open(file("paper.pdf", { mimeType: "text/html" }), "%PDF-1.4");
  fireEvent.click(await findByRole(panel(), "button", { name: "Open" }));
  await vi.waitFor(() => expect(viewer().querySelector(".viewer-pages")).toBeTruthy());
  expect(openPdf).toHaveBeenCalledWith("blob:preview-1", expect.anything());
  expect(created[0]!.type).toBe("application/pdf");
  expect(panel().querySelector("iframe")).toBeNull();
});

it.each([["a.png", "text/html", "image/png"], ["a.JPG", "text/html", "image/jpeg"], ["a.webp", "", "image/webp"], ["noext", "image/gif", "image/gif"]])(
  "types %s (declared %s) as %s by what it is", async (name, declared, type) => {
    open(file(name, { mimeType: declared }), "bytes");
    await findByRole(panel(), "button", { name: `Open ${name}` });
    expect(created[0]!.type).toBe(type);
  });

it("says it is loading until the bytes arrive, then releases the blob when closed", async () => {
  open(file("photo.png"));
  expect(panel().textContent).toContain("Loading preview…");
  await findByRole(panel(), "button", { name: "Open photo.png" });
  expect(panel().textContent).not.toContain("Loading preview…");
  dispose?.();
  dispose = undefined;
  expect(revoked).toEqual(["blob:preview-1"]);
});

it.each(["photo.png", "page.html", "data.csv", "report.doc"])("says that %s is no longer available when it is deleted", async (name) => {
  open(file(name), JSON.stringify({ error: "not found" }), { status: 404 });
  expect(await findByText(panel(), "This file is no longer available")).toBeTruthy();
  expect(queryByRole(panel(), "img")).toBeNull();
});

it.each([
  ["photo.png", "bytes"], ["quarterly-plan.docx", fixture("quarterly-plan.docx")], ["stock.xlsx", fixture("stock.xlsx")],
  ["page.html", "<p>Demo</p>"], ["data.csv", "A,B"],
] as const)("cancels %s when its preview closes while loading", async (name, bytes) => {
  let release!: (response: Response) => void;
  fetched.mockReturnValue(new Promise<Response>((resolve) => { release = resolve; }));
  dispose = render(() => <RoomFilePanel room={room} file={file(name)} onClose={onClose} />, host);
  const signal = fetched.mock.calls[0]![1].signal as AbortSignal;
  dispose();
  dispose = undefined;
  expect(signal.aborted).toBe(true);
  release(new Response(bytes));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(created).toHaveLength(0);
});

it("sends HTML source to the sandboxed preview page once, when the page loads", async () => {
  const source = '<!doctype html>\n<p onclick="alert(1)">Demo</p>';
  open(file("page.html"), source);
  const frame = await findByTitle(panel(), "Preview of page.html") as HTMLIFrameElement;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe("/api/html-preview");
  expect(frame.hasAttribute("srcdoc")).toBe(false);
  const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  fireEvent.load(frame);
  // Writing the document fires a second load.
  fireEvent.load(frame);
  expect(posted.mock.calls).toEqual([[source, "*"]]);
  expect(document.querySelector("p[onclick]")).toBeNull();
});

it("toggles HTML between its verbatim source and the frame, from one Source button", async () => {
  const source = '<!doctype html>\n<p onclick="alert(1)">Demo</p>';
  open(file("page.html"), source);
  await findByTitle(panel(), "Preview of page.html");
  expect(getAllByRole(panel(), "button", { name: "Source" })).toHaveLength(1);
  const toggle = getByRole(panel(), "button", { name: "Source" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(toggle);
  const text = panel().querySelector("pre");
  expect(text?.textContent).toBe(source);
  expect(text?.children).toHaveLength(0);
  expect(panel().querySelector("iframe")).toBeNull();
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(toggle);
  expect(panel().querySelector("iframe")).toBeTruthy();
});
