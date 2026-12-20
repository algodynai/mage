// @vitest-environment jsdom
import { fireEvent, getByRole, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { SegmentedControl } from "./SegmentedControl";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

const detail = [{ value: "simple", label: "Simple" }, { value: "full", label: "Full" }] as const;
const size = [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }] as const;

function mount<T extends string>(options: readonly { value: T; label: string }[], initial: T, extra: { disabled?: boolean; locked?: boolean; busy?: T; describedBy?: string; onChange?: (value: T) => void } = {}) {
  const [value, setValue] = createSignal(initial);
  dispose = render(() => <>
    <span id="seg-help">The help line.</span>
    <SegmentedControl label="Conversation detail" options={options} value={value()} disabled={extra.disabled} locked={extra.locked}
      busy={extra.busy} aria-describedby={extra.describedBy}
      onChange={(next) => { extra.onChange?.(next); setValue(() => next); }} />
  </>, document.body);
  return within(getByRole(document.body, "radiogroup", { name: "Conversation detail" }));
}

it("is a named radio group whose checked option is the only tab stop", () => {
  const group = mount(detail, "simple");
  const simple = group.getByRole("radio", { name: "Simple", checked: true });
  const full = group.getByRole("radio", { name: "Full", checked: false });
  expect(simple.tabIndex).toBe(0);
  expect(full.tabIndex).toBe(-1);
});

it("selects the clicked option, focuses it and reports it", () => {
  const onChange = vi.fn();
  const group = mount(detail, "simple", { onChange });
  const full = group.getByRole("radio", { name: "Full" });
  fireEvent.click(full);
  expect(onChange).toHaveBeenCalledWith("full");
  expect(group.getByRole("radio", { name: "Full", checked: true }).tabIndex).toBe(0);
  expect(document.activeElement).toBe(full);
});

it("is described by the help element passed through aria-describedby", () => {
  mount(detail, "simple", { describedBy: "seg-help" });
  expect(getByRole(document.body, "radiogroup", { name: "Conversation detail", description: "The help line." })).toBeTruthy();
});

it("shows a busy option as busy and ignores picks while a save runs", () => {
  const onChange = vi.fn();
  const group = mount(size, "m", { busy: "m", onChange });
  expect(getByRole(document.body, "radiogroup").getAttribute("aria-busy")).toBe("true");
  const medium = group.getByRole<HTMLButtonElement>("radio", { name: "Medium" });
  expect(medium.disabled).toBe(false);
  expect(medium.getAttribute("aria-checked")).toBe("true");
  medium.focus();
  fireEvent.click(group.getByRole("radio", { name: "Large" }));
  fireEvent.keyDown(medium, { key: "ArrowRight" });
  expect(onChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(medium);
});

it("locks the whole group with not-allowed semantics and ignores picks", () => {
  const onChange = vi.fn();
  const group = mount(detail, "simple", { locked: true, onChange });
  const control = getByRole(document.body, "radiogroup");
  expect(control.getAttribute("aria-disabled")).toBe("true");
  expect(control.getAttribute("aria-busy")).toBeNull();
  const full = group.getByRole<HTMLButtonElement>("radio", { name: "Full" });
  expect(full.disabled).toBe(true);
  fireEvent.click(full);
  fireEvent.keyDown(group.getByRole("radio", { name: "Simple" }), { key: "ArrowRight" });
  expect(onChange).not.toHaveBeenCalled();
});

it("moves the selection and focus with the arrow keys, wrapping at the ends", () => {
  const group = mount(size, "s");
  group.getByRole("radio", { name: "Small" }).focus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(group.getByRole("radio", { name: "Medium", checked: true })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(group.getByRole("radio", { name: "Large", checked: true })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(group.getByRole("radio", { name: "Small", checked: true })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(group.getByRole("radio", { name: "Large", checked: true })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  expect(group.getByRole("radio", { name: "Medium", checked: true })).toBe(document.activeElement);
});

it("jumps to the first and last option with Home and End", () => {
  const group = mount(size, "m");
  group.getByRole("radio", { name: "Medium" }).focus();
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(group.getByRole("radio", { name: "Large", checked: true })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(group.getByRole("radio", { name: "Small", checked: true })).toBe(document.activeElement);
});

it("ignores clicks and keys while disabled", () => {
  const onChange = vi.fn();
  const group = mount(detail, "simple", { disabled: true, onChange });
  const full = group.getByRole("radio", { name: "Full" }) as HTMLButtonElement;
  expect(full.disabled).toBe(true);
  fireEvent.click(full);
  fireEvent.keyDown(group.getByRole("radio", { name: "Simple" }), { key: "ArrowRight" });
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps moving to the right option after the options are reordered", () => {
  const [options, setOptions] = createSignal<readonly { value: string; label: string }[]>([{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }]);
  const [value, setValue] = createSignal("a");
  dispose = render(() => <SegmentedControl label="Order" options={options()} value={value()} onChange={setValue} />, document.body);
  setOptions((previous) => [...previous].reverse());
  const group = within(getByRole(document.body, "radiogroup", { name: "Order" }));
  group.getByRole("radio", { name: "Alpha" }).focus();
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(group.getByRole("radio", { name: "Beta", checked: true })).toBe(document.activeElement);
});
