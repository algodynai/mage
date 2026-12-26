import { createUniqueId } from "solid-js";
import { Icon } from "./Icon";
import "./Stepper.css";

/** A whole number between two bounds, changed one step at a time. */
export function Stepper(props: {
  value: number;
  min: number;
  max: number;
  label: string;
  decrementLabel: string;
  incrementLabel: string;
  onChange: (value: number) => void;
  describedBy?: string;
  /** ID of the value, for a `<label>` outside. */
  id?: string;
}) {
  const generated = createUniqueId();
  const id = () => props.id ?? generated;
  let fewer!: HTMLButtonElement;
  let more!: HTMLButtonElement;
  function step(by: number, pressed: HTMLButtonElement, other: HTMLButtonElement) {
    const next = Math.min(props.max, Math.max(props.min, props.value + by));
    if (next === props.value) return;
    const focused = document.activeElement === pressed;
    props.onChange(next);
    // A button that reaches its bound is disabled and drops the focus.
    if (focused && (next === props.min || next === props.max)) other.focus();
  }
  return <div class="ui-stepper" role="group" aria-label={props.label} aria-describedby={props.describedBy}>
    <button ref={fewer} type="button" aria-label={props.decrementLabel} aria-controls={id()} disabled={props.value <= props.min}
      onClick={() => step(-1, fewer, more)}><Icon name="minus" size={14} aria-hidden="true" /></button>
    <output id={id()} aria-live="polite">{props.value}</output>
    <button ref={more} type="button" aria-label={props.incrementLabel} aria-controls={id()} disabled={props.value >= props.max}
      onClick={() => step(1, more, fewer)}><Icon name="plus" size={14} aria-hidden="true" /></button>
  </div>;
}
