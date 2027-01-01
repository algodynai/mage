import { Show, useContext } from "solid-js";
import { OpenStateContext } from "./open-state";
import { list, shown } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";

const flex = { start: "flex-start", center: "center", end: "flex-end", between: "space-between" } as Record<string, string>;

export const Stack = (component: DrawnProps) => <div class={`g-stack gap-${component.props.gap ?? "m"}`}
  classList={{ row: component.props.direction === "row", wrap: component.props.wrap === true }}
  style={{ "align-items": flex[String(component.props.align)], "justify-content": flex[String(component.props.justify)] }}>
  {component.children}
</div>;

export const Grid = (component: DrawnProps) => <div class={`g-grid gap-${component.props.gap ?? "m"}`} style={{
  "--columns": list(component.props.columns).map((width) => `minmax(0,${Number(width) || 1}fr)`).join(" "),
}}>{component.children}</div>;

export const Panel = (component: DrawnProps) => <section class={`g-panel ${component.props.tone ?? "outlined"}`}>
  <Show when={component.props.title}><h3>{shown(component.props.title)}</h3></Show>
  {component.children}
</section>;

export function Details(component: DrawnProps) {
  const memory = useContext(OpenStateContext);
  const key = () => `${memory?.block}:${component.path}:${shown(component.props.title)}`;
  return <details class="g-details" open={memory?.disclosures.get(key())}
    onToggle={(event) => memory?.disclosures.set(key(), event.currentTarget.open)}>
    <summary>{shown(component.props.title)}</summary>
    <div class="g-stack gap-m">{component.children}</div>
  </details>;
}
