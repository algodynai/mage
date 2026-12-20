import { For, Show } from "solid-js";
import { Icon, type IconName } from "./Icon";
import "./SegmentedControl.css";

export type SegmentedOption<T extends string> = { value: T; label: string; icon?: IconName };

/**
 * One choice out of a few, as a radio group. The selected option is the only tab stop; arrow keys move and select
 * (wrapping), Home and End jump to the ends.
 */
export function SegmentedControl<T extends string>(props: {
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange(next: T): void;
  disabled?: boolean;
  "aria-describedby"?: string;
}) {
  function onKeyDown(event: KeyboardEvent, index: number) {
    const last = props.options.length - 1;
    const target = event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % props.options.length
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (index - 1 + props.options.length) % props.options.length
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : undefined;
    if (target === undefined || props.disabled) return;
    event.preventDefault();
    props.onChange(props.options[target]!.value);
    // Read the buttons from the DOM: after a reorder they no longer match a list kept by index.
    (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')[target]?.focus();
  }

  return <div class="ui-segmented" role="radiogroup" aria-label={props.label} aria-describedby={props["aria-describedby"]}>
    <For each={props.options}>{(option, index) =>
      <button type="button" role="radio" disabled={props.disabled}
        aria-checked={props.value === option.value} tabIndex={props.value === option.value ? 0 : -1}
        onClick={() => { if (props.value !== option.value) props.onChange(option.value); }}
        onKeyDown={(event) => onKeyDown(event, index())}>
        <Show when={option.icon}>{(name) => <Icon name={name()} aria-hidden="true" />}</Show>{option.label}
      </button>
    }</For>
  </div>;
}
