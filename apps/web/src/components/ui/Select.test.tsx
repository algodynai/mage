import { fireEvent, getByRole, getByText, queryByRole } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { expect, it, vi } from "vitest";
import { Select } from "./Select";

it("opens from the keyboard or click and requests the focused option", () => {
  const change = vi.fn();
  const [value, setValue] = createSignal("ask");
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Select label="Device access" value={value()} onChange={change}
    options={[{ value: "ask", label: "Ask" }, { value: "allow", label: "Allow", detail: "For this device" }]} />, root);
  try {
    const trigger = getByRole(root, "button", { name: "Device access" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const first = getByRole(root, "option", { name: "Ask" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowDown" });
    const second = getByRole(root, "option", { name: "Allow" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "Enter" });
    expect(change).toHaveBeenCalledWith("allow");
    expect(trigger.textContent).toBe("Ask");
    setValue("allow");
    expect(getByText(trigger, "For this device")).toBeTruthy();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(getByRole(root, "option", { name: "Allow" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(queryByRole(root, "listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  } finally { dispose(); root.remove(); }
});


it("shows only the label in a compact trigger and marks the chosen option with a check slot", () => {
  const change = vi.fn();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Select compact aria-label="Role of Marc B." value="user" onChange={change}
    options={[
      { value: "user", label: "User", detail: "Chats with public agents and the agents of their teams." },
      { value: "admin", label: "Admin", detail: "Also approves people and manages the teams they’re in." },
      { value: "superadmin", label: "Superadmin", detail: "Full control of this gateway, its agents and extensions." },
    ]} />, root);
  try {
    const trigger = getByRole(root, "button", { name: "Role of Marc B." });
    expect(trigger.textContent).toBe("User");
    expect(trigger.textContent).not.toContain("Chats with public agents");
    fireEvent.click(trigger);
    const options = Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual(["User", "Admin", "Superadmin"]);
    expect(options.map((option) => option.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(options[0]!.querySelector("svg.lucide-check")).toBeTruthy();
    expect(options[1]!.querySelector("svg")).toBeNull();
    expect(options[2]!.querySelector("svg")).toBeNull();
    expect(options[1]!.textContent).toContain("Also approves people and manages the teams they’re in.");
    expect(options[1]!.getAttribute("aria-description")).toBe("Also approves people and manages the teams they’re in.");
    fireEvent.click(options[1]!);
    expect(change).toHaveBeenCalledWith("admin");
  } finally { dispose(); root.remove(); }
});
