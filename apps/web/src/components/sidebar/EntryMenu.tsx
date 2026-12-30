/* The entries of the New menu and of the Add menu. An entry with choices asks for one in the same menu. */
import { A } from "@solidjs/router";
import { createSignal, For, Show, type JSX } from "solid-js";
import { Icon } from "../ui/Icon";
import type { SidebarEntry } from "./items";

export function EntryMenu(props: {
  entries: SidebarEntry[];
  disabled?: (entry: SidebarEntry) => boolean;
  /** An entry or a choice was taken. */
  onPick?: () => void;
  /** The content changed to the choices. */
  onAsk?: () => void;
  /** Content after the entries. The choices take its place too. */
  children?: JSX.Element;
}) {
  // The entry as it was at the click, so a new read does not take the question away.
  const [asked, setAsked] = createSignal<SidebarEntry>();
  const content = (entry: SidebarEntry) => <><Icon name={entry.icon} aria-hidden="true" />{entry.label}</>;

  return (
    <Show when={asked()} fallback={<>
      <For each={props.entries}>{(entry) => (
        <Show when={entry.href} fallback={
          <button type="button" class="session-action" disabled={props.disabled?.(entry)} onClick={(event) => {
            if (!entry.choices) {
              props.onPick?.();
              entry.run?.();
              return;
            }
            // The menu stays open.
            event.stopPropagation();
            const panel = event.currentTarget.parentElement!;
            setAsked(entry);
            queueMicrotask(() => {
              panel.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
              props.onAsk?.();
            });
          }}>{content(entry)}</button>
        }>{(href) =>
          <A class="session-action" href={href()} onClick={() => props.onPick?.()}>{content(entry)}</A>
        }</Show>
      )}</For>
      {props.children}
    </>}>
      {(entry) => <>
        <div class="durable-group-menu-label">{entry().title}</div>
        <For each={entry().choices}>{(choice) =>
          <A class="session-action" href={choice.href} onClick={() => props.onPick?.()}>{choice.label}</A>
        }</For>
      </>}
    </Show>
  );
}
