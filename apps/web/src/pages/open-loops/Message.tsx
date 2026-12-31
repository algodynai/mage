import { A } from "@solidjs/router";
import { onCleanup, Show } from "solid-js";
import type { Notice } from "./list-state";

/** How long the message stays, when it has neither the focus nor the pointer. */
const stayMs = 6000;

/** The message of this page. The shared toast has no action. */
export function Message(props: { notice: Notice; onDone: () => void }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let focused = false;
  let pointed = false;
  const wait = () => {
    clearTimeout(timer);
    if (!focused && !pointed) timer = setTimeout(() => props.onDone(), stayMs);
  };
  wait();
  onCleanup(() => clearTimeout(timer));
  return <div class="open-loops-message" classList={{ plain: !props.notice.undo && !props.notice.link }}
    onPointerEnter={() => { pointed = true; wait(); }} onPointerLeave={() => { pointed = false; wait(); }}
    onFocusIn={() => { focused = true; wait(); }} onFocusOut={() => { focused = false; wait(); }}>
    <span role={props.notice.failed ? "alert" : undefined}>{props.notice.text}</span>
    <Show when={props.notice.link}>{(link) => <A href={link().href}>{link().label}</A>}</Show>
    <Show when={props.notice.undo}>{(undo) => <button type="button" onClick={() => undo()()}>Undo</button>}</Show>
  </div>;
}
