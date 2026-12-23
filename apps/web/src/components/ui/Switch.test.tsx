import { fireEvent, getByRole } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { expect, it, vi } from "vitest";
import { Switch } from "./Switch";

it("requests a change and displays only the caller's checked value", () => {
  const change = vi.fn();
  const [checked, setChecked] = createSignal(false);
  const [disabled, setDisabled] = createSignal(false);
  const root = document.createElement("div");
  document.body.append(root);

  const dispose = render(() => <Switch aria-label="Run jobs" checked={checked()} disabled={disabled()} onChange={change} />, root);
  try {
    const control = getByRole(root, "switch", { name: "Run jobs" });
    fireEvent.click(control);
    expect(change).toHaveBeenLastCalledWith(true);
    expect(control.getAttribute("aria-checked")).toBe("false");
    setChecked(true);
    expect(control.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(control);
    expect(change).toHaveBeenLastCalledWith(false);
    setDisabled(true);
    (control as HTMLButtonElement).click();
    expect(change).toHaveBeenCalledTimes(2);
  } finally { dispose(); root.remove(); }
});

it("ignores clicks while busy, but keeps the keyboard focus", () => {
  const change = vi.fn();
  const [busy, setBusy] = createSignal(false);
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Switch aria-label="Run jobs" checked busy={busy()} onChange={change} />, root);
  try {
    const control = getByRole<HTMLButtonElement>(root, "switch", { name: "Run jobs" });
    control.focus();
    setBusy(true);
    // A browser drops the focus of a natively disabled button. jsdom does not, so check the attribute itself.
    expect(control.disabled).toBe(false);
    expect(control.getAttribute("aria-disabled")).toBe("true");
    control.click();
    expect(change).not.toHaveBeenCalled();
    setBusy(false);
    control.click();
    expect(change).toHaveBeenCalledOnce();
  } finally { dispose(); root.remove(); }
});
