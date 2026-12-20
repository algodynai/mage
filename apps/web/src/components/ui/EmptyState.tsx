import { Show, type JSX } from "solid-js";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import "./EmptyState.css";

/** Nothing here yet: an icon tile, a title, an optional line on what to do and an optional action (outlined, or solid for the one thing to do). */
export function EmptyState(props: {
  icon?: IconName;
  title: string;
  details?: JSX.Element;
  tone?: "danger";
  children?: JSX.Element;
  action?: { label: string; icon?: IconName; onClick: () => void; solid?: boolean; size?: "sm" | "md" };
}) {
  return <div class="ui-empty-state">
    <Show when={props.icon}>{(icon) => <span class="ui-empty-state-tile" classList={{ "ui-empty-state-tile--danger": props.tone === "danger" }}><Icon name={icon()} aria-hidden="true" /></span>}</Show>
    <h2>{props.title}</h2>
    <Show when={props.children}><p>{props.children}</p></Show>
    {props.details}
    <Show when={props.action}>{(action) =>
      <Button variant={action().solid ? "primary" : "secondary"} size={action().size ?? (action().solid ? "md" : undefined)} icon={action().icon} onClick={() => action().onClick()}>{action().label}</Button>
    }</Show>
  </div>;
}
