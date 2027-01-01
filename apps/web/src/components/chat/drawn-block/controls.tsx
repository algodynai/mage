import { createEffect, createUniqueId, Index, Show } from "solid-js";
import { controlOptions, shown, sliderRange, withUnit } from "@mage/shared/ui-values";
import { Rich } from "./values";
import { useControl } from "./control-state";
import type { DrawnProps } from "./drawn-components";

export function Toggle(component: DrawnProps) {
  const control = useControl(component);
  return <label class="g-toggle">
    <input type="checkbox" checked={control.value() === true} disabled={control.disabled()}
      onChange={(event) => control.change(event.currentTarget.checked)} />
    <span>{shown(component.props.label)}</span>
  </label>;
}

export function Slider(component: DrawnProps) {
  const range = () => sliderRange(component.props);
  const control = useControl(component, () => `${range().min}:${range().max}`);
  const label = () => shown(component.props.label);
  const amount = () => withUnit(shown(control.value()), component.props.unit);
  let input!: HTMLInputElement;
  // The value is set after the range, else the browser clamps it to the old one.
  createEffect(() => {
    const { min, max, step } = range();
    Object.assign(input, { min: String(min), max: String(max), step: String(step) });
    input.value = String(control.value());
  });
  return <label class="g-field">
    <span class="g-between"><span>{label()}</span><b class="g-amount">{amount()}</b></span>
    <input ref={input} type="range" aria-label={label()} aria-valuetext={amount()} disabled={control.disabled()}
      onInput={(event) => control.change(Number(event.currentTarget.value))} />
  </label>;
}

const signature = (values: unknown) => JSON.stringify(controlOptions(values).map((option) => option.value));

export function Tabs(component: DrawnProps) {
  const options = () => controlOptions(component.props.items);
  const control = useControl(component, () => signature(component.props.items));
  return <div class="g-tabs" role="group" aria-label="Views">
    <Index each={options()}>{(option) => <button type="button" aria-pressed={control.value() === option().value}
      disabled={control.disabled()} onClick={() => control.change(option().value)}>{option().label}</button>}</Index>
  </div>;
}

export function Choice(component: DrawnProps) {
  const options = () => controlOptions(component.props.options);
  const control = useControl(component, () => signature(component.props.options));
  const group = createUniqueId();
  return <div class="g-choice" role="radiogroup" aria-label="Options">
    <Index each={options()}>{(option) => <label>
      <input type="radio" name={group} checked={control.value() === option().value} disabled={control.disabled()}
        onChange={() => control.change(option().value)} />
      <span>
        <strong>{option().label}</strong>
        <Show when={option().recommended}><em>Recommended</em></Show>
        <Show when={option().description}><small><Rich text={option().description} /></small></Show>
      </span>
    </label>}</Index>
  </div>;
}

export function Select(component: DrawnProps) {
  const options = () => controlOptions(component.props.options);
  const control = useControl(component, () => signature(component.props.options));
  let select!: HTMLSelectElement;
  // Set after the options, so that the browser has the entry to select.
  createEffect(() => {
    options();
    const value = control.value();
    select.value = typeof value === "string" ? value : "";
    if (value === null) select.selectedIndex = 0;
  });
  return <label class="g-field">
    <span>{shown(component.props.label)}</span>
    <select ref={select} aria-label={shown(component.props.label)} disabled={control.disabled()}
      onChange={(event) => control.change(event.currentTarget.value)}>
      <Show when={control.value() === null}><option value="" disabled>Choose…</option></Show>
      <Index each={options()}>{(option) => <option value={option().value}>{option().label}</option>}</Index>
    </select>
  </label>;
}

export function Input(component: DrawnProps) {
  const number = () => component.props.kind === "number";
  const control = useControl(component, () => String(component.props.kind));
  const text = () => {
    const value = control.value();
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  };
  let field!: HTMLInputElement & HTMLTextAreaElement;
  createEffect(() => {
    const value = text();
    // A half number, such as "-", reads as "". A write would remove it. "1.0" and 1 are the same number.
    if (field.value === value || (number() && field.value !== "" && Number(field.value) === control.value())) return;
    field.value = value;
  });
  const attributes = () => ({
    "aria-label": shown(component.props.label),
    placeholder: component.props.placeholder ? shown(component.props.placeholder) : undefined,
    maxLength: 2000,
    disabled: control.disabled(),
    onInput: (event: InputEvent & { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      const typed = event.currentTarget.value.slice(0, 2000);
      control.change(number() ? (typed.trim() && Number.isFinite(Number(typed)) ? Number(typed) : "") : typed);
    },
  });
  return <label class="g-field">
    <span>{shown(component.props.label)}</span>
    <Show when={component.props.kind === "long"} fallback={
      <input ref={field} type={number() ? "number" : component.props.kind === "date" ? "date" : "text"} {...attributes()} />
    }>
      <textarea ref={field} rows="3" {...attributes()} />
    </Show>
  </label>;
}
