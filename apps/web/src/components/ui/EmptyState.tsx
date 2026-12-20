import { Show, type JSX } from "solid-js";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import "./EmptyState.css";

/** Nothing here yet: an icon tile, a title, one line on what to do and an optional outlined action. */
export function EmptyState(props: {
  icon?: IconName;
  title: string;
  children?: JSX.Element;
  action?: { label: string; icon?: IconName; onClick: () => void };
}) {
  return <div class="ui-empty-state">
    <Show when={props.icon}>{(icon) => <span class="ui-empty-state-tile"><Icon name={icon()} aria-hidden="true" /></span>}</Show>
    <h2>{props.title}</h2>
    <Show when={props.children}><p>{props.children}</p></Show>
    <Show when={props.action}>{(action) => <Button icon={action().icon} onClick={() => action().onClick()}>{action().label}</Button>}</Show>
  </div>;
}
