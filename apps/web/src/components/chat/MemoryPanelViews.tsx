import { createUniqueId, Show, type JSX } from "solid-js";
import { PanelViewSwitch } from "../ui/PanelViewSwitch";
import "./ContextTab.css";

export type MemoryView = "memory" | "context";
const views = [{ id: "memory", label: "Memory" }, { id: "context", label: "Context" }] as const;

/** The Memory panel: the Memory and Context tabs with access to context details, else the memory alone. */
export function MemoryPanelViews(props: {
  access: boolean;
  view: MemoryView;
  onViewChange(view: MemoryView): void;
  memory: () => JSX.Element;
  /** Runs only while the Context tab is on screen. */
  context: () => JSX.Element;
}) {
  const panelId = createUniqueId();
  return <Show when={props.access} fallback={props.memory()}>
    <div class="memory-views">
      <PanelViewSwitch label="Show" views={views} value={props.view} onChange={props.onViewChange} panelId={panelId} />
      <div class="memory-views-scroll" id={panelId} role="tabpanel" aria-labelledby={`${panelId}-tab-${props.view}`}>
        <Show when={props.view === "context"} fallback={props.memory()}>{props.context()}</Show>
      </div>
    </div>
  </Show>;
}
