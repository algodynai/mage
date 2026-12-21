import { For, Show, type JSX } from "solid-js";
import { Button, ButtonLink } from "./Button";
import { Icon, type IconName } from "./Icon";
import "./EmptyState.css";

export type EmptyStateAction = { label: string; icon?: IconName } &
  ({ onClick: () => void; solid?: boolean; size?: "sm" | "md"; disabled?: boolean } | { href: string });

/** An empty page with an optional action or link. */
export function EmptyState(props: {
  icon?: IconName;
  title: string;
  details?: JSX.Element;
  tone?: "danger";
  children?: JSX.Element;
  action?: EmptyStateAction;
  variant?: "page";
  actions?: EmptyStateAction[];
  alert?: boolean;
}) {
  const content = <div class="ui-empty-state" classList={{ "ui-empty-state--page": props.variant === "page" }} role={props.alert ? "alert" : undefined}>
    <Show when={props.icon}>{(icon) => <span class="ui-empty-state-tile" classList={{ "ui-empty-state-tile--danger": props.tone === "danger" }}><Icon name={icon()} aria-hidden="true" /></span>}</Show>
    <Show when={props.variant === "page"} fallback={<h2>{props.title}</h2>}>
      <h1>{props.title}</h1>
    </Show>
    <Show when={props.children}><p>{props.children}</p></Show>
    {props.details}
    <Show when={props.actions?.length}>
      <div class="ui-empty-state-actions">
        <For each={props.actions}>{(action) => "href" in action
          ? <ButtonLink size="md" href={action.href} icon={action.icon}>{action.label}</ButtonLink>
          : <Button size="md" icon={action.icon} disabled={action.disabled} onClick={() => action.onClick()}>{action.label}</Button>}
        </For>
      </div>
    </Show>
    <Show when={!props.actions?.length && props.action}>{(value) => {
      const link = () => {
        const action = value();
        return "href" in action ? action : undefined;
      };
      const button = () => {
        const action = value();
        return "onClick" in action ? action : undefined;
      };
      return <Show when={link()} fallback={<Show when={button()}>{(action) =>
        <Button variant={action().solid ? "primary" : "secondary"} size={action().size ?? (action().solid ? "md" : undefined)}
          icon={action().icon} disabled={action().disabled} onClick={() => action().onClick()}>{action().label}</Button>
      }</Show>}>
        {(action) => <ButtonLink href={action().href} icon={action().icon}>{action().label}</ButtonLink>}
      </Show>;
    }}</Show>
  </div>;

  return props.variant === "page" ? <div class="ui-empty-page">{content}</div> : content;
}
