import { Index, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { list, shown } from "@mage/shared/ui-values";
import { Rich } from "./values";
import type { DrawnProps } from "./drawn-components";

export const Heading = (component: DrawnProps) => <Dynamic
  component={component.props.level === 1 ? "h1" : component.props.level === 3 ? "h3" : "h2"}>
  {shown(component.props.text)}
</Dynamic>;

export const Text = (component: DrawnProps) =>
  <p class={`tone-${component.props.tone ?? "default"} size-${component.props.size ?? "m"}`}><Rich text={component.props.text} /></p>;

export function List(component: DrawnProps) {
  const items = () => list(component.props.items).filter((item) => item !== null);
  return <Dynamic component={component.props.kind === "number" ? "ol" : "ul"} class={`g-list ${component.props.kind ?? "bullet"}`}>
    <Index each={items()}>{(item) => <li><Rich text={item()} /></li>}</Index>
  </Dynamic>;
}

export const Badge = (component: DrawnProps) =>
  <span class={`g-badge tone-${component.props.tone ?? "neutral"}`}>{shown(component.props.text)}</span>;

export const Divider = () => <hr />;

export const Code = (component: DrawnProps) => <pre><code>{shown(component.props.code)}</code></pre>;

export const Stat = (component: DrawnProps) => <div class="g-stat">
  <span>{shown(component.props.label)}</span>
  <strong class={`tone-${component.props.tone ?? "neutral"}`}>{shown(component.props.value)}</strong>
  <Show when={component.props.hint}><small>{shown(component.props.hint)}</small></Show>
</div>;
