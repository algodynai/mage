import { createSignal, Index, Show } from "solid-js";
import type { AgentRunFile, AskFile } from "@mage/shared/types";
import { formatFileSize } from "../../lib/attachments";
import { Icon } from "../ui/Icon";
import { Viewer } from "../viewer/Viewer";
import { escapeHidden } from "./escape-hidden";
import "./AgentFiles.css";

/** The files of a request or a reply. `text` shows them as facts only, as the approval card does. */
export function AgentFiles(props: { files?: (AgentRunFile | AskFile)[]; form: "button" | "text" }) {
  return (
    <Show when={props.files?.length}>
      <ul class={`agent-files agent-files--${props.form}`} aria-label="Files">
        {/* By position: a new read of a live run must not replace a chip that has the focus or an open viewer. */}
        <Index each={props.files}>{(file) => <li><AgentFileChip file={file()} form={props.form} /></li>}</Index>
      </ul>
    </Show>
  );
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** Every type without a viewer kind downloads. */
function viewerKind(mimeType = ""): "image" | "pdf" | undefined {
  const type = mimeType.toLowerCase();
  if (type === "application/pdf") return "pdf";
  return IMAGE_TYPES.includes(type) ? "image" : undefined;
}

function download(href: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = "";
  link.click();
}

function AgentFileChip(props: { file: AskFile & Partial<AgentRunFile>; form: "button" | "text" }) {
  const name = () => escapeHidden(props.file.name);
  const fileId = () => props.form === "button" ? props.file.fileId : undefined;
  const note = () => props.form === "button" && !props.file.fileId ? "Not copied" : formatFileSize(props.file.size);
  const [open, setOpen] = createSignal(false);
  const content = () => <>
    <Icon name="paperclip" size={14} aria-hidden="true" />
    <span class="agent-file-name">{name()}</span>
    <span class="agent-file-size">{note()}</span>
  </>;
  return (
    <Show when={fileId()} fallback={<span class="agent-file" title={name()}>{content()}</span>}>
      {(id) => {
        const href = () => `/api/media/download/${encodeURIComponent(id())}`;
        const label = (verb: string) => [`${verb} ${name()}`, note()].filter(Boolean).join(", ");
        return (
          <Show when={viewerKind(props.file.mimeType)} fallback={
            <button type="button" class="agent-file" title={name()} aria-label={label("Download")} onClick={() => download(href())}>{content()}</button>
          }>
            {(kind) => <>
              <button type="button" class="agent-file" title={name()} aria-label={label("Open")} onClick={(event) => {
                // The viewer gives the focus back to this chip. Safari does not focus a clicked button.
                event.currentTarget.focus();
                setOpen(true);
              }}>{content()}</button>
              <Show when={open()}><Viewer items={[{ url: href(), name: name(), kind: kind() }]} onClose={() => setOpen(false)} /></Show>
            </>}
          </Show>
        );
      }}
    </Show>
  );
}
