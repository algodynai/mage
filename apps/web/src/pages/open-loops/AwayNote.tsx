import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { Button } from "../../components/ui/Button";
import { Icon } from "../../components/ui/Icon";
import type { Away } from "./gateway-reads";

function missing(agents: string[]) {
  if (agents.length === 1) return `${agents[0]}’s items are missing from this list.`;
  const names = agents.length > 3 || !agents.length
    ? undefined : `${agents.slice(0, -1).join(", ")} and ${agents.at(-1)}`;
  return names ? `The items of ${names} are missing from this list.` : "Its items are missing from this list.";
}

/**
 * Says that the items of a linked gateway are missing. A screen reader hears it when it appears, and again after
 * each failed **Try again**.
 */
export function AwayNote(props: { away: () => Away | undefined; onRetry: () => void }) {
  const line = createMemo<string>((last) => {
    const away = props.away();
    return away ? `The gateway “${away.gateway}” ${away.old ? "needs an update" : "did not answer"}. ${missing(away.agents)}` : last;
  }, "");
  const failures = createMemo<number>((last) => props.away()?.failures ?? last, 0);
  const [text, setText] = createSignal("");
  // A live region speaks a change only: it is drawn empty, and emptied before the same words.
  createEffect(on([line, failures], () => {
    setText("");
    queueMicrotask(() => setText(line()));
  }));
  let button!: HTMLButtonElement;
  // The focus must stay on the page when the note goes with it.
  onCleanup(() => {
    if (document.activeElement !== button) return;
    const page = button.closest(".open-loops");
    queueMicrotask(() => {
      if (!page?.isConnected) return;
      (page.querySelector<HTMLElement>(".open-loops-row")
        ?? document.querySelector<HTMLElement>(".open-loops-new-button"))?.focus();
    });
  });
  // Not `disabled`: that takes the focus from the button.
  const off = () => props.away()?.retrying;
  return <div class="open-loops-away">
    <Icon name="cloud-off" size={16} aria-hidden="true" />
    <span role="status">{text()}</span>
    <Button ref={(element: HTMLButtonElement) => button = element} size="md" aria-disabled={off() ? "true" : undefined}
      onClick={() => { if (!off()) props.onRetry(); }}>Try again</Button>
  </div>;
}
