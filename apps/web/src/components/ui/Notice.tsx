import { Show, type JSX } from "solid-js";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import "./Notice.css";

/**
 * A failure to load or save, announced as an alert, with an outlined action on the right ("Retry" by default).
 * A page can pass `tone`, `icon` and `role` for a heads-up that is not a failure; with none of them it is the danger alert.
 */
export function Notice(props: {
  children: JSX.Element;
  actionIcon?: IconName | false;
  actionLabel?: string;
  onAction?: () => void;
  busy?: boolean;
  actionDisabled?: boolean;
  /** Let the action shrink and wrap its label (a narrow notice with a two-word action). */
  actionWrap?: boolean;
  tone?: "danger" | "warning" | "neutral";
  icon?: IconName;
  role?: "alert" | "status" | "note";
}) {
  return <div class="ui-notice" classList={{ "ui-notice--action-wrap": props.actionWrap }} role={props.role ?? "alert"} data-tone={props.tone === "danger" ? undefined : props.tone}>
    <Icon name={props.icon ?? (props.tone === "neutral" ? "info" : "triangle-alert")} aria-hidden="true" />
    <span class="ui-notice-text">{props.children}</span>
    <Show when={props.onAction}>{(action) =>
      <Button icon={props.actionIcon === false ? undefined : props.actionIcon ?? "rotate-cw"} disabled={props.busy || props.actionDisabled} loading={props.busy} loadingLabel={props.actionLabel ?? "Retrying…"} onClick={() => action()()}>{props.actionLabel ?? "Retry"}</Button>
    }</Show>
  </div>;
}

/**
 * A heads-up that does not stop anything: a warm box with a warning icon. A page's own reason for being blocked can
 * name another icon and announce itself as an alert.
 */
export function WarningBox(props: { children: JSX.Element; icon?: IconName; role?: "note" | "alert" | "status"; class?: string; actions?: JSX.Element; "aria-label"?: string }) {
  return <div class={props.class ? `ui-warning-box ${props.class}` : "ui-warning-box"} role={props.role ?? "note"} aria-label={props["aria-label"]}>
    <Icon name={props.icon ?? "triangle-alert"} aria-hidden="true" />
    <span>{props.children}</span>
    {props.actions}
  </div>;
}
