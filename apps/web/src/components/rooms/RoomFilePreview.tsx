import { Icon } from "../ui/Icon";
import { createEffect, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { ChatProjectFile } from "../../api/chat-projects";
import { roomFileHref, type RoomRef } from "../../api/rooms";
import { apiFetch } from "../../api/core";
import { formatFileSize } from "../../lib/attachments";
import { renderMarkdown } from "../../lib/markdown";
import { Button } from "../ui/Button";
import { Viewer } from "../viewer/Viewer";
import { Tooltip } from "../ui/Tooltip";
import { useIsPhone } from "../../lib/viewport";
import { formatFeedDay } from "../chat/FeedTranscript";
import "./RoomFilePreview.css";
import { fileTypeLabel, roomFileBlobType, roomFileIcon, roomFileKind, type RoomFileKind } from "./roomFiles";
import { csvRows } from "./parseCsv";
import { sanitizeWordHtml } from "./wordHtml";
import { cappedRoomSheet, readRoomSpreadsheet, ROOM_SHEET_COLUMN_LIMIT, RoomSpreadsheetPreview } from "./RoomSpreadsheetPreview";

const MB = 1024 * 1024;
/** Largest file fetched for a preview, per kind (uploads go up to 25 MB). */
export const PREVIEW_LIMITS: Record<Exclude<RoomFileKind, "other">, number> = {
  image: 10 * MB, pdf: 10 * MB, markdown: MB, text: MB, docx: 5 * MB, xlsx: 5 * MB, html: 5 * MB, csv: 5 * MB,
};

type Loaded = { kind: "image" | "pdf"; url: string } | { kind: "markdown" | "docx"; html: string } | { kind: "text"; text: string }
  | { kind: "html"; text: string }
  | { kind: "xlsx" | "csv"; sheets: Awaited<ReturnType<typeof readRoomSpreadsheet>> };

async function load(room: RoomRef, file: ChatProjectFile, kind: Exclude<RoomFileKind, "other">, signal: AbortSignal): Promise<Loaded> {
  const response = await apiFetch(roomFileHref(room, file.id), { signal });
  if (!response.ok) throw Object.assign(new Error("Room file request failed"), { status: response.status });
  if (kind === "html") {
    const text = await response.text();
    signal.throwIfAborted();
    return { kind, text };
  }
  if (kind === "text") return { kind, text: await response.text() };
  if (kind === "markdown") return { kind, html: renderMarkdown(await response.text(), { filesAsText: true }) };
  if (kind === "docx") {
    const arrayBuffer = await response.arrayBuffer();
    signal.throwIfAborted();
    const { convertToHtml } = await import("mammoth/mammoth.browser.min.js");
    signal.throwIfAborted();
    const { value } = await convertToHtml({ arrayBuffer }, { includeEmbeddedStyleMap: false });
    signal.throwIfAborted();
    return { kind, html: sanitizeWordHtml(value) };
  }
  if (kind === "csv") {
    const text = await response.text();
    signal.throwIfAborted();
    // Keep one extra column so the sheet can report truncation.
    return { kind, sheets: [cappedRoomSheet(file.name, csvRows(text, ROOM_SHEET_COLUMN_LIMIT + 1))] };
  }
  if (kind === "xlsx") return { kind, sheets: await readRoomSpreadsheet(response, signal) };
  const blob = new Blob([await response.blob()], { type: roomFileBlobType(file, kind) });
  signal.throwIfAborted();
  return { kind, url: URL.createObjectURL(blob) };
}

/** What a file is, shown when there is nothing to render: an unsupported type, an oversized file or a failed load. */
function Pane(props: { file: ChatProjectFile; note?: string; children?: JSX.Element }) {
  const size = () => formatFileSize(props.file.size);
  return <div class="room-file-pane">
    <Icon name={roomFileIcon(props.file)} class="room-file-pane-icon" aria-hidden="true" />
    <h2>{props.file.name}</h2>
    <Show when={props.note}><p>{props.note}</p></Show>
    <dl>
      <dt>Type</dt><dd>{fileTypeLabel(props.file) || props.file.mimeType || "File"}</dd>
      <Show when={size()}><dt>Size</dt><dd>{size()}</dd></Show>
      <Show when={props.file.createdAt}><dt>Added</dt><dd>{formatFeedDay(props.file.createdAt!)}</dd></Show>
    </dl>
    {props.children}
  </div>;
}

/** The gateway's preview page has its own policy, so CDN resources load. The page waits for the source. */
function HtmlFrame(props: { name: string; source: string }) {
  let sent = false;
  return <iframe class="room-file-frame" sandbox="allow-scripts" title={"Preview of " + props.name} src="/api/html-preview"
    onLoad={(event) => {
      if (sent) return;
      sent = true;
      // The sandboxed frame has an opaque origin, which only "*" matches.
      event.currentTarget.contentWindow?.postMessage(props.source, "*");
    }} />;
}

function createRoomFileContent(props: { room: RoomRef; file: ChatProjectFile }) {
  const href = () => roomFileHref(props.room, props.file.id);
  const kind = roomFileKind(props.file);
  const tooLarge = kind !== "other" && props.file.size > PREVIEW_LIMITS[kind];
  const abort = new AbortController();
  const fetchable = kind !== "other" && !tooLarge;
  const [content, setContent] = createSignal<Loaded | "missing" | "failed" | undefined>();
  const [checked, setChecked] = createSignal(false);
  const [showSource, setShowSource] = createSignal(false);
  const htmlLoaded = () => {
    const state = content();
    return typeof state === "object" && state.kind === "html";
  };
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]);
  const fail = (error: unknown) => {
    if (abort.signal.aborted) return;
    setContent((error as { status?: number })?.status === 404 ? "missing" : "failed");
  };
  if (fetchable) {
    void load(props.room, props.file, kind, signal).then((loaded) => {
      if (!abort.signal.aborted) setContent(loaded);
      else if ("url" in loaded) URL.revokeObjectURL(loaded.url);
    }, fail);
  } else {
    void apiFetch(href(), { signal }).then((response) => {
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 404) fail({ status: 404 });
    }, fail).finally(() => { if (!abort.signal.aborted) setChecked(true); });
  }
  onCleanup(() => {
    abort.abort();
    const loaded = content();
    if (typeof loaded === "object" && "url" in loaded) URL.revokeObjectURL(loaded.url);
  });
  const body = () => {
    const state = content();
    if (state === "missing") return null;
    if (state === "failed") return <Pane file={props.file} note="Could not load the preview." />;
    if (!state) return fetchable ? <p class="room-file-status" role="status">Loading preview…</p>
      : <Pane file={props.file} note={tooLarge ? "Too large to preview" : undefined} />;
    switch (state.kind) {
      case "image": case "pdf": return null;
      case "text": return <pre class="room-file-text">{state.text}</pre>;
      case "markdown": case "docx": return <div class="room-file-document" innerHTML={state.html} />;
      case "html": return showSource() ? <pre class="room-file-text">{state.text}</pre>
        : <HtmlFrame name={props.file.name} source={state.text} />;
      case "xlsx": case "csv": return <RoomSpreadsheetPreview sheets={state.sheets} />;
    }
  };
  const viewable = () => {
    const state = content();
    return typeof state === "object" && (state.kind === "image" || state.kind === "pdf") ? state : undefined;
  };
  const source = () => <Show when={htmlLoaded()}>
    <Button variant={showSource() ? "primary" : "secondary"} aria-pressed={showSource()} onClick={() => setShowSource((shown) => !shown)}>Source</Button>
  </Show>;
  return { href, body, source, viewable, ready: () => !!content() || checked(), missing: () => content() === "missing" };
}

type Preview = ReturnType<typeof createRoomFileContent>;

/** A preview laid out in its container: images zoom in the Viewer, PDFs open there, all other kinds show in place. */
function InlinePreview(props: { preview: Preview; file: ChatProjectFile }) {
  const [zoom, setZoom] = createSignal(false);
  return <Show when={props.preview.viewable()} fallback={props.preview.body()}>{(loaded) => <>
    <Show when={loaded().kind === "image"} fallback={
      <Pane file={props.file}><Button onClick={() => setZoom(true)}>Open</Button></Pane>
    }>
      <button type="button" class="room-file-inline-image" onClick={() => setZoom(true)} aria-label={`Open ${props.file.name}`}>
        <img src={loaded().url} alt={props.file.name} />
      </button>
    </Show>
    <Show when={zoom()}>
      <Viewer items={[{ url: loaded().url, name: props.file.name, kind: loaded().kind, downloadUrl: props.preview.href() }]} onClose={() => setZoom(false)} />
    </Show>
  </>}</Show>;
}

export function RoomFilePreviewBody(props: {
  room: RoomRef;
  file: ChatProjectFile;
  onReady: (result: { missing: boolean; open?: () => void }) => void;
}) {
  const preview = createRoomFileContent(props);
  createEffect(() => {
    if (!preview.ready()) return;
    const url = preview.viewable()?.url;
    props.onReady({ missing: preview.missing(), open: url ? () => { window.open(url, "_blank", "noopener"); } : undefined });
  });
  return <div class="room-file-inline">
    {preview.source()}
    <InlinePreview preview={preview} file={props.file} />
  </div>;
}

/** A room file beside the conversation. It is not modal, so the member can keep typing. */
export function RoomFilePanel(props: { room: RoomRef; file: ChatProjectFile; onClose: () => void; onBack?: () => void }) {
  const preview = createRoomFileContent(props);
  const isPhone = useIsPhone();
  let close!: HTMLButtonElement;
  let back: HTMLButtonElement | undefined;
  onMount(() => { if (isPhone() || props.onBack) (back ?? close).focus({ preventScroll: true }); });
  return <div class="room-file-panel">
    <header class="panel-surface-header room-file-panel-head">
      <Show when={props.onBack}>
        <Tooltip label="Back to room">
          <button ref={back} type="button" class="chat-toolbar-button room-panel-icon-btn" aria-label="Back to room" onClick={() => props.onBack?.()}>
            <Icon name="arrow-left" aria-hidden="true" />
          </button>
        </Tooltip>
      </Show>
      <h2 title={props.file.name}>{props.file.name}</h2>
      {preview.source()}
      <Tooltip label="Download">
        <a class="chat-toolbar-button room-panel-icon-btn" aria-label="Download" href={preview.href()} download={props.file.name}>
          <Icon name="download" aria-hidden="true" />
        </a>
      </Tooltip>
      <button ref={close} type="button" class="chat-toolbar-button room-panel-icon-btn" aria-label="Close file preview" onClick={props.onClose}>
        <Icon name="x" aria-hidden="true" />
      </button>
    </header>
    <div class="panel-surface-body room-file-panel-body">
      <div class="room-file-inline">
        <Show when={!preview.missing()} fallback={<p class="room-file-status" role="status">This file is no longer available</p>}>
          <InlinePreview preview={preview} file={props.file} />
        </Show>
      </div>
    </div>
  </div>;
}
