import { For, Show } from "solid-js";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import type { createChatAttachmentRuntime } from "../../lib/chat-runtime";

export function ComposerAttachmentNotices(props: { drop?: boolean; dropText?: string; error?: string }) {
  return <>
    <Show when={props.drop}>
      <div class="drop-banner" role="status"><Icon name="paperclip" size={15} aria-hidden="true" />{props.dropText ?? "Drop files into the chat."}</div>
    </Show>
    <Show when={props.error}>
      {(error) => <div class="upload-error" role="alert">{error()}</div>}
    </Show>
  </>;
}

export function PendingAttachments(props: {
  files: ReturnType<typeof createChatAttachmentRuntime>;
  /** The files cannot change, with no upload to tell about. */
  locked?: boolean;
}) {
  return (
    <Show when={props.files.pendingFiles().length}>
      <div class="pending-attachments">
        <For each={props.files.pendingFiles()}>{(item) =>
          <div class="attachment-pill">
            <Show when={item.previewUrl} fallback={
              <span class="attachment-file-icon">
                <Icon name={/\.(?:csv|xlsx?)$/i.test(item.name) ? "file-spreadsheet" : "file"} aria-hidden="true" />
              </span>
            }>
              {(url) => <img class="attachment-thumb" src={url()} alt="" />}
            </Show>
            <span class="attachment-name" title={item.name}>{item.name}</span>
            <Button variant="ghost" class="attachment-remove" aria-label={`Remove ${item.name}`}
              disabled={props.locked || props.files.uploadingFiles()} onClick={() => props.files.removeFile(item.id)}><Icon name="x" size={14} aria-hidden="true" /></Button>
          </div>
        }</For>
        <Show when={props.files.uploadingFiles()}>
          <span class="uploading-label" role="status"><Icon name="loader-circle" size={12} aria-hidden="true" />Uploading…</span>
        </Show>
      </div>
    </Show>
  );
}
