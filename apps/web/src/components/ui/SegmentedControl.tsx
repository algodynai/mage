import { For, Show } from "solid-js";
import { Icon, type IconName } from "./Icon";
import "./SegmentedControl.css";

export type SegmentedOption<T extends string> = { value: T; label: string; icon?: IconName; disabled?: boolean };

/**
 * One choice out of a few, as a radio group. The selected option is the only tab stop; arrow keys move and select
 * (wrapping), Home and End jump to the ends.
 */
export function SegmentedControl<T extends string>(props: {
  label?: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange(next: T): void;
  disabled?: boolean;
  /** A fixed setting (locked in config): dimmed, not-allowed and `aria-disabled`. */
  locked?: boolean;
  /** The option being saved: shows a spinner there, sets `aria-busy` and ignores picks. */
  busy?: T;
  /** Another control of the same list is being saved: ignores picks, but keeps its look and its focus. */
  held?: boolean;
  /** Icon options show only their icon; the label becomes the button's accessible name and title. */
  iconOnly?: boolean;
  /** Only left and right change the value; up, down, Home and End bubble to an enclosing menu. */
  horizontalOnly?: boolean;
  /** Fill the available width with equal-width buttons (for a phone row's own line). */
  stretch?: boolean;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}) {
  const off = () => !!(props.disabled || props.locked || props.held || props.busy !== undefined);

  function onKeyDown(event: KeyboardEvent, index: number) {
    if (props.horizontalOnly && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const last = props.options.length - 1;
    const target = event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % props.options.length
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (index - 1 + props.options.length) % props.options.length
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : undefined;
    if (target === undefined || off() || props.options[target]!.disabled) return;
    event.preventDefault();
    const radios = () => (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
    // Focus before onChange so a dialog opened by the pick remembers the target as its return focus.
    radios()?.[target]?.focus();
    props.onChange(props.options[target]!.value);
    // Read again after a reorder: the new option may no longer sit at the same index.
    radios()?.[target]?.focus();
  }

  return <div class="ui-segmented" classList={{ "ui-segmented-icon-only": !!props.iconOnly, "ui-segmented--stretch": props.stretch }} role="radiogroup" aria-label={props.label} aria-labelledby={props["aria-labelledby"]}
    aria-describedby={props["aria-describedby"]} aria-disabled={props.locked ? true : undefined}
    aria-busy={props.busy !== undefined ? true : undefined}
    onMouseDown={(event) => { if (props.busy !== undefined) event.preventDefault(); }}>
    <For each={props.options}>{(option, index) =>
      <button type="button" role="radio" disabled={props.disabled || props.locked || option.disabled} aria-disabled={props.held || undefined}
        aria-label={props.iconOnly && option.icon ? option.label : undefined}
        title={props.iconOnly && option.icon ? option.label : undefined}
        aria-checked={props.value === option.value} tabIndex={props.value === option.value ? 0 : -1}
        onClick={(event) => {
          if (off()) return;
          event.currentTarget.focus();
          if (props.value !== option.value) props.onChange(option.value);
        }}
        onKeyDown={(event) => onKeyDown(event, index())}>
        <Show when={props.busy === option.value}><Icon name="loader-circle" aria-hidden="true" /></Show>
        <Show when={option.icon}>{(name) => <Icon name={name()} aria-hidden="true" />}</Show>
        <Show when={!(props.iconOnly && option.icon)}>{option.label}</Show>
      </button>
    }</For>
  </div>;
}
