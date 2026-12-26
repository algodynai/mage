import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { ThreadWorking } from "../chat/ThreadWorking";
import { RoomAgentAvatar } from "./RoomAgentAvatar";
import "./MentionPicker.css";

/** One agent that the picker offers. `token` is the text that follows `@`. */
export type MentionOption = {
  id: string;
  token: string;
  name: string;
  wireId: string;
  avatar?: string;
  role?: string;
  gateway?: string;
  working?: boolean;
};

const rowHeight = 46;
const passiveKeys = new Set(["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape", "Shift", "Control", "Alt", "Meta"]);

function rank(agent: MentionOption, query: string) {
  const token = agent.token.toLowerCase();
  const name = agent.name.toLowerCase();
  return token.startsWith(query) || name.startsWith(query) ? 0 : token.includes(query) || name.includes(query) ? 1 : -1;
}

function Name(props: { text: string; typed: string }) {
  const at = () => props.typed ? props.text.toLowerCase().indexOf(props.typed.toLowerCase()) : -1;
  return <Show when={at() >= 0} fallback={props.text}>
    {props.text.slice(0, at())}<b>{props.text.slice(at(), at() + props.typed.length)}</b>{props.text.slice(at() + props.typed.length)}
  </Show>;
}

/** The `@` picker of a message box: filter, highlight, keys, insertion and the menu. */
export function createMentionPicker(props: {
  agents: () => MentionOption[];
  text: () => string;
  setText: (text: string) => void;
  textarea: () => HTMLTextAreaElement | undefined;
  locked?: () => boolean;
  /** A pick replaces the space that already follows the typed name. */
  joinSpace?: () => boolean;
  onPlaced?: () => void;
}) {
  const listId = createUniqueId();
  let list: HTMLDivElement | undefined;
  const [cursor, setCursor] = createSignal(0);
  const [picking, setPicking] = createSignal(false);
  const [highlighted, setHighlighted] = createSignal(0);
  const token = () => props.text().slice(0, cursor()).match(/(?<!\w)@([A-Za-z0-9_-]*)$/);
  const query = () => token()?.[1] ?? "";
  const options = createMemo(() => {
    const typed = query().toLowerCase();
    return props.agents().map((agent) => ({ agent, rank: rank(agent, typed) })).filter((item) => item.rank >= 0)
      .sort((a, b) => a.rank - b.rank).map((item) => item.agent);
  });
  const typing = () => !props.locked?.() && picking() && !!token();
  const open = () => typing() && props.agents().length > 0;
  const active = () => options()[highlighted()];
  const optionId = (agent: MentionOption) => `${listId}-${agent.id}`;
  createEffect(() => { query(); setHighlighted(0); });
  createEffect(() => {
    const top = highlighted() * rowHeight;
    if (list && open() && (top < list.scrollTop || top + rowHeight > list.scrollTop + list.clientHeight)) list.scrollTop = Math.min(top, Math.max(0, top + rowHeight - list.clientHeight));
  });

  function place(start: number, end: number, text: string, caret = start + text.length) {
    const textarea = props.textarea();
    if (!textarea || props.locked?.()) return;
    const next = props.text().slice(0, start) + text + props.text().slice(end);
    props.setText(next);
    setCursor(caret);
    setPicking(false);
    textarea.value = next;
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
    props.onPlaced?.();
  }
  function accept(agent: MentionOption) {
    const match = token();
    if (!match) return;
    const end = cursor() + (props.text().slice(cursor()).match(/^[A-Za-z0-9_-]*/)?.[0].length ?? 0);
    const existingSpace = (props.joinSpace?.() ?? true) && props.text()[end] === " ";
    place(match.index ?? 0, existingSpace ? end + 1 : end, `@${agent.token} `);
  }
  /** Types `@` at the caret and opens the picker, as the `@` button does. */
  function openAtCaret() {
    const textarea = props.textarea();
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const prefix = start && !/\s/.test(props.text()[start - 1]) ? " @" : "@";
    const separator = /^[A-Za-z0-9_-]/.test(props.text().slice(end)) ? " " : "";
    place(start, end, prefix + separator, start + prefix.length);
    setPicking(true);
  }
  function sync(textarea: HTMLTextAreaElement) {
    setCursor(textarea.selectionStart);
    setPicking(true);
  }
  /** True when the picker used the key. */
  function keydown(event: KeyboardEvent) {
    if (event.isComposing || !open()) return false;
    const count = options().length;
    const agent = active();
    if (event.key === "Escape") setPicking(false);
    else if (count && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      setHighlighted((index) => (index + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
    } else if (agent && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) accept(agent);
    else return false;
    event.preventDefault();
    return true;
  }

  function Menu(menu: { label: string; header?: string; empty: (query: string) => string }) {
    return <Show when={open()}>
      <div class="room-comp-menu" onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}>
        <Show when={menu.header}><div class="room-comp-head">{menu.header}</div></Show>
        <div ref={list} id={listId} class="room-comp-options" role="listbox" aria-label={menu.label}>
          <For each={options()} fallback={<div class="room-comp-empty">{menu.empty(query())}</div>}>{(agent, index) =>
            <div id={optionId(agent)} role="option" class="room-comp-opt" aria-selected={index() === highlighted()}
              classList={{ on: index() === highlighted() }}
              onMouseEnter={() => setHighlighted(index())}
              onClick={() => accept(agent)}>
              <RoomAgentAvatar agent={agent} size={24} />
              <span class="room-comp-opt-text">
                <span class="room-comp-opt-name"><Name text={agent.name} typed={query()} /><Show when={agent.gateway}> <span class="room-comp-opt-gateway">@{agent.gateway}</span></Show></span>
                <Show when={agent.role}><span class="room-comp-opt-role">{agent.role}</span></Show>
              </span>
              <Show when={agent.working}>
                <span class="room-comp-opt-status"><ThreadWorking decorative />Working</span>
              </Show>
            </div>
          }</For>
        </div>
        <div class="room-comp-keys">↑↓ to choose · Enter to insert · Esc to close</div>
      </div>
    </Show>;
  }

  return {
    Menu, listId, open, typing, keydown, sync, place, openAtCaret,
    close: () => setPicking(false),
    /** For keyup: a navigation key must not reopen the picker. */
    syncAfterKey(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
      if (!passiveKeys.has(event.key)) sync(event.currentTarget);
    },
    activeId: () => open() && active() ? optionId(active()!) : undefined,
  };
}
