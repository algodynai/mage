import type { JSX } from "solid-js";
import "./Switch.css";

/** While `busy` it ignores clicks but stays focusable: a natively disabled button drops the keyboard focus to the page. */
export function Switch(props: {
  checked: boolean;
  onChange(next: boolean): void;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
  title?: string;
  thumbIcon?: JSX.Element;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  return <button type="button" class="ui-switch" role="switch" aria-checked={props.checked}
    aria-label={props["aria-label"] ?? props.label} aria-describedby={props["aria-describedby"]} title={props.title}
    aria-description={props.disabled ? props.title : undefined} aria-busy={props.busy || undefined} disabled={props.disabled} aria-disabled={props.busy || undefined}
    onClick={() => { if (!props.busy) props.onChange(!props.checked); }}>
    <span aria-hidden="true">{props.thumbIcon}</span>
  </button>;
}
