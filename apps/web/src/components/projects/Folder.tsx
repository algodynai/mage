/* The folder box. The Projects settings page and the New project form share it. */
import { Show } from "solid-js";
import { Icon } from "../ui/Icon";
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
