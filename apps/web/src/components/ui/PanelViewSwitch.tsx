import { For, type JSX } from "solid-js";
import "./PanelViewSwitch.css";

type View<T extends string> = { id: T; label: string; extra?: JSX.Element };

/** A segmented tablist that switches the views of one panel, with an optional slot at its far end. */
export function PanelViewSwitch<T extends string>(props: {
  label: string;
  views: readonly View<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Id of the tabpanel the tabs control. Tab ids are `${panelId}-tab-${view id}`. */
  panelId: string;
  trailing?: JSX.Element;
}) {
  const tabId = (id: string) => `${props.panelId}-tab-${id}`;
  function keyDown(event: KeyboardEvent, index: number) {
    const last = props.views.length - 1;
    const next = event.key === "ArrowRight" ? (index + 1) % props.views.length
      : event.key === "ArrowLeft" ? (index + last) % props.views.length
      : event.key === "Home" ? 0 : event.key === "End" ? last : undefined;
    if (next === undefined) return;
    event.preventDefault();
    props.onChange(props.views[next]!.id);
    document.getElementById(tabId(props.views[next]!.id))?.focus();
  }
  return <div class="panel-view-switch">
    <div class="panel-view-switch-tabs" role="tablist" aria-label={props.label}>
      <For each={props.views}>{(view, index) => <button type="button" role="tab" id={tabId(view.id)}
        aria-selected={props.value === view.id} aria-controls={props.panelId} tabIndex={props.value === view.id ? 0 : -1}
        onClick={() => props.onChange(view.id)} onKeyDown={(event) => keyDown(event, index())}>{view.label}{view.extra}</button>}</For>
    </div>
    {props.trailing ? <div class="panel-view-switch-trailing">{props.trailing}</div> : null}
  </div>;
}
