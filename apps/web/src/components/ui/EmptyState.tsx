import { Show, type JSX } from "solid-js";
import { Button, ButtonLink } from "./Button";
import { Icon, type IconName } from "./Icon";
import "./EmptyState.css";

/** An empty page with an optional action or link. */
export function EmptyState(props: {
  icon?: IconName;
  title: string;
  details?: JSX.Element;
  tone?: "danger";
  children?: JSX.Element;
  action?: { label: string; icon?: IconName } & ({ onClick: () => void; solid?: boolean; size?: "sm" | "md"; disabled?: boolean } | { href: string });
}) {
  return <div class="ui-empty-state">
    <Show when={props.icon}>{(icon) => <span class="ui-empty-state-tile" classList={{ "ui-empty-state-tile--danger": props.tone === "danger" }}><Icon name={icon()} aria-hidden="true" /></span>}</Show>
    <h2>{props.title}</h2>
    <Show when={props.children}><p>{props.children}</p></Show>
    {props.details}
    <Show when={props.action}>{(value) => {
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
}
