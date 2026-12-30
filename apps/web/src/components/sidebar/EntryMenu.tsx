/* The entries of the New menu and of the Add menu. An entry with choices asks for one in the same menu. */
import { A } from "@solidjs/router";
import { createSignal, For, Show, type JSX } from "solid-js";
import { Icon } from "../ui/Icon";
import type { SidebarEntry, SidebarFace } from "./items";
import "./EntryMenu.css";

/** The small face of a row of a menu. */
export function MenuFace(props: { face: SidebarFace }) {
  const value = props.face;
  if (value === "hash") return <span class="menu-face">#</span>;
  if ("icon" in value) return <span class="menu-face"><Icon name={value.icon} aria-hidden="true" /></span>;
  return <span class="menu-face session-avatar">{value.avatar()}</span>;
}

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
  // The question as it was at the click, so a new read does not take it away.
  const [asked, setAsked] = createSignal<Pick<SidebarEntry, "title" | "search" | "choices">>();
  const [query, setQuery] = createSignal("");
  const content = (entry: SidebarEntry) => <><Icon name={entry.icon} aria-hidden="true" />{entry.label}</>;
  const found = () => {
    const wanted = query().trim().toLocaleLowerCase();
    return asked()!.choices!.filter((choice) => choice.label.toLocaleLowerCase().includes(wanted));
  };

  return (
    <Show when={asked()} fallback={<>
      <For each={props.entries}>{(entry) => (
        <Show when={entry.href} fallback={
          <button type="button" class="session-action" disabled={props.disabled?.(entry)} onClick={(event) => {
            const choices = entry.choices;
            if (!choices) {
              props.onPick?.();
              entry.run?.();
              return;
            }
            // The menu stays open.
            event.stopPropagation();
            const panel = event.currentTarget.parentElement!;
            setQuery("");
            setAsked({ title: entry.title, search: entry.search, choices });
            queueMicrotask(() => {
              (panel.querySelector<HTMLElement>("input") ?? panel.querySelector<HTMLElement>(".session-action"))
                ?.focus({ preventScroll: true });
              props.onAsk?.();
            });
          }}>{content(entry)}</button>
        }>{(href) =>
          <A class="session-action" href={href()} onClick={() => props.onPick?.()}>{content(entry)}</A>
        }</Show>
      )}</For>
      {props.children}
    </>}>
      {(question) => <>
        <div class="durable-group-menu-label">{question().title}</div>
        <Show when={question().search}>{(placeholder) =>
          // The sidebar menu closes on a click inside it.
          <input type="search" class="menu-search" aria-label={placeholder()} placeholder={placeholder()}
            autocomplete="off" spellcheck={false} onClick={(event) => event.stopPropagation()}
            onInput={(event) => setQuery(event.currentTarget.value)} />
        }</Show>
        <For each={found()}>{(choice) => {
          const title = choice.gateway ? `Runs on ${choice.gateway} (linked gateway)` : undefined;
          const body = () => <>
            <Show when={choice.face}>{(face) => <MenuFace face={face()} />}</Show>
            <span class="menu-name">{choice.label}</span>
            <Show when={choice.gateway}>{(host) => <span class="durable-agent-sr-only">, on {host()}</span>}</Show>
          </>;
          return (
            <Show when={choice.href} fallback={
              <button type="button" class="session-action entry-choice" title={title}
                onClick={() => { props.onPick?.(); choice.run?.(); }}>{body()}</button>
            }>{(href) =>
              <A class="session-action entry-choice" href={href()} title={title} onClick={() => props.onPick?.()}>{body()}</A>
            }</Show>
          );
        }}</For>
      </>}
    </Show>
  );
}
