/* The Add menu of a group page: the entries of the sources, then the items that can move into the group. */
import { A } from "@solidjs/router";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { positionSidebarMenu } from "../AgentSidebar";
import type { SidebarEntry, SidebarItem } from "../sidebar/items";
import { Icon } from "../ui/Icon";

export type Candidate = { item: SidebarItem; group?: string };

export function AddMenu(props: { entries: SidebarEntry[]; candidates: Candidate[]; move: (item: SidebarItem) => void }) {
  let button!: HTMLButtonElement;
  let panel: HTMLDivElement | undefined;
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const found = () => {
    const wanted = query().trim().toLocaleLowerCase();
    return props.candidates.filter(({ item }) => item.name.toLocaleLowerCase().includes(wanted));
  };
  const close = (refocus = false) => {
    setOpen(false);
    panel = undefined;
    if (refocus) button.focus();
  };
  const outside = (event: PointerEvent) => {
    const target = event.target as Node;
    if (open() && !panel?.contains(target) && !button.contains(target)) close();
  };
  const escape = (event: KeyboardEvent) => {
    if (open() && event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  };
  document.addEventListener("pointerdown", outside);
  document.addEventListener("keydown", escape);
  onCleanup(() => {
    document.removeEventListener("pointerdown", outside);
    document.removeEventListener("keydown", escape);
  });

  const place = () => {
    if (!panel?.isConnected) return;
    const box = button.getBoundingClientRect();
    const position = positionSidebarMenu(box, panel.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    panel.style.left = `${position.left}px`;
    panel.style.top = `${position.top}px`;
  };

  const face = (item: SidebarItem) => {
    const value = item.face;
    if (value === "hash") return <span class="group-add-face">#</span>;
    if ("icon" in value) return <span class="group-add-face"><Icon name={value.icon} aria-hidden="true" /></span>;
    return <span class="group-add-face session-avatar">{value.avatar()}</span>;
  };

  return (<>
    <button ref={button} type="button" class="group-add" aria-label="Add" aria-haspopup="true" aria-expanded={open()}
      onClick={() => { setQuery(""); setOpen(!open()); }}>
      <Icon name="plus" size={16} aria-hidden="true" /><span>Add</span>
    </button>
    <Show when={open()}>
      <Portal>
        <div class="session-menu durable-menu group-add-menu" role="group" aria-label="Add to group"
          ref={(element) => {
            panel = element;
            queueMicrotask(() => {
              place();
              (element.querySelector<HTMLElement>("input") ?? element.querySelector<HTMLElement>("a, button"))?.focus({ preventScroll: true });
            });
          }}>
          <For each={props.entries}>{(entry) => (
            <Show when={entry.href} fallback={
              <button type="button" class="session-action" onClick={() => { close(); entry.run?.(); }}>
                <Icon name={entry.icon} aria-hidden="true" />{entry.label}
              </button>
            }>{(href) =>
              <A class="session-action" href={href()} onClick={() => close()}>
                <Icon name={entry.icon} aria-hidden="true" />{entry.label}
              </A>
            }</Show>
          )}</For>
          <Show when={props.candidates.length}>
            <hr class="session-menu-separator" />
            <div class="durable-group-menu-label">Move to this group</div>
            <input type="search" class="group-add-search" aria-label="Find in the sidebar" placeholder="Find in the sidebar"
              autocomplete="off" spellcheck={false} onInput={(event) => setQuery(event.currentTarget.value)} />
            <For each={found()}>{(candidate) => (
              <button type="button" class="session-action group-add-item"
                onClick={() => { close(true); props.move(candidate.item); }}>
                {face(candidate.item)}
                <span class="group-add-name">{candidate.item.name}</span>
                <Show when={candidate.group}><span class="group-add-group">{candidate.group}</span></Show>
              </button>
            )}</For>
          </Show>
        </div>
      </Portal>
    </Show>
  </>);
}
