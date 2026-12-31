/* The folder box and the path dialog. The Projects settings page and the New project form share them. */
import { createSignal, createUniqueId, Show } from "solid-js";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import "../settings/settings.css";
import "./Folder.css";

export function FolderBox(props: {
  /** The chosen folder, as the person reads it. */
  folder?: string;
  /** The accessible name of a chosen folder, which a click changes. */
  changeLabel?: string;
  describedBy?: string;
  disabled?: boolean;
  onChoose(): void;
}) {
  return <Show when={props.folder} fallback={
    <button type="button" class="projects-folder-choose" aria-describedby={props.describedBy} disabled={props.disabled} onClick={props.onChoose}>
      <Icon name="folder" aria-hidden="true" />Choose a folder<Icon name="chevron-right" aria-hidden="true" />
    </button>
  }>{(folder) =>
    <button type="button" class="projects-folder-choose projects-folder-chosen" aria-describedby={props.describedBy}
      aria-label={props.changeLabel} disabled={props.disabled} onClick={props.onChoose}>
      <Icon name="folder" aria-hidden="true" />
      <span class="projects-folder-names">
        <span class="projects-folder-name">{folderName(folder())}</span>
        <span class="projects-folder-path">{folder()}</span>
      </span>
      <span class="projects-folder-change">Change</span>
    </button>
  }</Show>;
}

/** The last part of a path. */
export const folderName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** One path field. `choose` can refuse with an error, which shows below the field. */
export function FolderPathDialog(props: { title: string; folder?: string; choose(path: string): void | Promise<void>; onClose(): void }) {
  const id = createUniqueId();
  const [path, setPath] = createSignal(props.folder ?? "");
  const [error, setError] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [input, setInput] = createSignal<HTMLInputElement>();

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (saving() || !path().trim()) return;
    setError("");
    setSaving(true);
    try {
      await props.choose(path().trim());
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return <Modal sheet title={props.title} initialFocus={input()} onClose={props.onClose} dismissible={!saving()}
    footer={<>
      <Button size="md" disabled={saving()} onClick={props.onClose}>Cancel</Button>
      <Button size="md" variant="primary" type="submit" form={id} disabled={saving() || !path().trim()} loading={saving()}>Use this folder</Button>
    </>}>
    <form id={id} class="projects-folder-form" onSubmit={(event) => void submit(event)}>
      <label for={`${id}-path`}>Folder path</label>
      <input ref={setInput} id={`${id}-path`} class="setting-input" value={path()} disabled={saving()} spellcheck={false} autocapitalize="off"
        onInput={(event) => { setPath(event.currentTarget.value); setError(""); }}
        aria-invalid={!!error() || undefined} aria-describedby={error() ? `${id}-error` : undefined} />
      <Show when={error()}><p id={`${id}-error`} role="alert">{error()}</p></Show>
    </form>
  </Modal>;
}
