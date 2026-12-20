// @vitest-environment jsdom
import { fireEvent, getByRole, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { SegmentedControl } from "./SegmentedControl";
import type { IconName } from "./Icon";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

const detail = [{ value: "simple", label: "Simple" }, { value: "full", label: "Full" }] as const;
const size = [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }] as const;

function mount<T extends string>(options: readonly { value: T; label: string; icon?: IconName }[], initial: T, extra: { disabled?: boolean; locked?: boolean; busy?: T; describedBy?: string; onChange?: (value: T) => void } = {}) {
  const [value, setValue] = createSignal(initial);
  dispose = render(() => <>
    <span id="seg-help">The help line.</span>
    <SegmentedControl label="Conversation detail" options={options} value={value()} disabled={extra.disabled} locked={extra.locked}
      busy={extra.busy} aria-describedby={extra.describedBy}
      onChange={(next) => { extra.onChange?.(next); setValue(() => next); }} />
  </>, document.body);
  return within(getByRole(document.body, "radiogroup", { name: "Conversation detail" }));
}

it("renders an option's icon before its label and keeps the label as its name", () => {
  const group = mount([
    { value: "standard", label: "Standard" },
    { value: "featured", label: "Featured", icon: "star" },
    { value: "hidden", label: "Hidden", icon: "eye-off" },
  ] as const, "standard");
  const featured = group.getByRole("radio", { name: "Featured" });
  const icon = featured.querySelector("svg");
  expect(icon?.getAttribute("class")).toContain("lucide-star");
  expect(icon?.nextSibling?.textContent).toBe("Featured");
  expect(group.getByRole("radio", { name: "Standard" }).querySelector("svg")).toBeNull();
});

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

const themes = [
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
  { value: "system", label: "System", icon: "monitor" },
] as const;

it("renders icon options as icon buttons named and titled by their label", () => {
  const [value, setValue] = createSignal("system");
  dispose = render(() => <SegmentedControl label="Theme" options={themes} value={value()} iconOnly onChange={setValue} />, document.body);
  const group = within(getByRole(document.body, "radiogroup", { name: "Theme" }));
  const dark = group.getByRole("radio", { name: "Dark" });
  expect(dark.getAttribute("title")).toBe("Dark");
  expect(dark.textContent).toBe("");
  fireEvent.click(dark);
  expect(group.getByRole("radio", { name: "Dark", checked: true })).toBe(dark);
});

it("can limit its keys to left and right so up, down, Home and End bubble out", () => {
  const [value, setValue] = createSignal("dark");
  dispose = render(() => <SegmentedControl label="Theme" options={themes} value={value()} iconOnly horizontalOnly onChange={setValue} />, document.body);
  const group = within(getByRole(document.body, "radiogroup", { name: "Theme" }));
  const dark = group.getByRole("radio", { name: "Dark" });
  const bubbled: string[] = [];
  const record = (event: KeyboardEvent) => bubbled.push(event.key);
  document.addEventListener("keydown", record);
  dark.focus();
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    dark.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(value()).toBe("dark");
    expect(document.activeElement).toBe(dark);
  }
  document.removeEventListener("keydown", record);
  expect(bubbled).toEqual(["ArrowDown", "ArrowUp", "Home", "End"]);
  const right = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  dark.dispatchEvent(right);
  expect(right.defaultPrevented).toBe(true);
  expect(value()).toBe("system");
  expect(group.getByRole("radio", { name: "System", checked: true })).toBe(document.activeElement);
  const left = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(left);
  expect(left.defaultPrevented).toBe(true);
  expect(value()).toBe("dark");
});
