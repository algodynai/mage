import { onCleanup, onMount } from "solid-js";
import type { OpenLoop } from "../../api/open-loops";
import type { createOpenLoops } from "./list-state";

type State = ReturnType<typeof createOpenLoops>;
type Actions = {
  press(item: OpenLoop, row: HTMLButtonElement): void;
  close(item: OpenLoop, page: HTMLElement): void;
  newTask(): void;
  toggleRead(id: string, page: HTMLElement): void;
  /** Closes the New task box when the focus is in it. False when it is not. */
  cancelTask(): boolean;
};

const textField = (target: EventTarget | null) => target instanceof HTMLElement
  ? target.closest<HTMLElement>('input, textarea, select, [contenteditable]:not([contenteditable="false"])') : null;

const overlays = () => [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]')]
  .filter((element) => !element.closest("[hidden]"));
/** The full-screen item of a phone is a dialog of this page: Undo stays on in it, the other keys do not. */
const fullItem = (element: Element) => element.matches(".open-loops-full");

/** J and K move over the visible rows, E closes, U switches read and unread, N starts a task, Escape collapses, Command or Control Z undoes. */
export function createKeys(state: State, actions: Actions) {
  const onKey = (event: KeyboardEvent) => {
    const page = document.querySelector<HTMLElement>(".open-loops");
    const open = overlays();
    if (!page || event.defaultPrevented || !open.every(fullItem)) return;
    const key = event.key.toLowerCase();
    const field = textField(event.target);
    if (key === "z" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
      const undo = state.notice()?.undo;
      if (!undo || (field && ((field as HTMLInputElement).value || field.textContent))) return;
      event.preventDefault();
      return undo();
    }
    if (open.length || field || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const rows = [...page.querySelectorAll<HTMLButtonElement>(".open-loops-row")];
    const focused = document.activeElement?.closest<HTMLElement>(".open-loops-item");
    const at = rows.findIndex((row) => focused?.contains(row));
    if (key === "j" || key === "k") {
      event.preventDefault();
      const next = at < 0 ? (key === "j" ? 0 : -1) : at + (key === "j" ? 1 : -1);
      rows[next]?.focus();
    } else if (key === "e") {
      const item = focused && state.item(focused.dataset.id!);
      if (!item || event.repeat) return;
      event.preventDefault();
      actions.close(item, page);
    } else if (key === "u") {
      const id = focused?.dataset.id;
      if (!id || event.repeat || state.unread(id) === undefined) return;
      event.preventDefault();
      actions.toggleRead(id, page);
    } else if (key === "n") {
      event.preventDefault();
      actions.newTask();
    } else if (key === "escape") {
      if (actions.cancelTask()) return event.preventDefault();
      const item = state.openItem();
      const row = item && rows.find((row) => row.closest<HTMLElement>(".open-loops-item")?.dataset.id === item.id);
      if (!row) return;
      event.preventDefault();
      row.focus();
      actions.press(state.item(item.id)!, row);
    }
  };
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));
}
