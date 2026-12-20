import { Show, type JSX } from "solid-js";
import { Button } from "./Button";
import { Icon } from "./Icon";
import "./Notice.css";

/** A failure to load or save, announced as an alert, with an outlined action on the right ("Retry" by default). */
export function Notice(props: { children: JSX.Element; actionLabel?: string; onAction?: () => void; busy?: boolean }) {
  return <div class="ui-notice" role="alert">
    <Icon name="triangle-alert" aria-hidden="true" />
    <span class="ui-notice-text">{props.children}</span>
    <Show when={props.onAction}>{(action) =>
      <Button icon="rotate-cw" disabled={props.busy} loading={props.busy} loadingLabel="Retrying…" onClick={() => action()()}>{props.actionLabel ?? "Retry"}</Button>
    }</Show>
  </div>;
}

/** A heads-up that does not stop anything: a warm box with a warning icon. */
export function WarningBox(props: { children: JSX.Element }) {
  return <div class="ui-warning-box" role="note">
    <Icon name="triangle-alert" aria-hidden="true" />
    <span>{props.children}</span>
  </div>;
}
