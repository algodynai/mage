// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { expect, it, vi } from "vitest";
import { ActionMenu } from "./ActionMenu";

it("describes a disabled action without activating it", () => {
  const onSelect = vi.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const dispose = render(() => <ActionMenu label="More for Digest" class="" trigger="More"
    items={[{ label: "Delete", disabled: true, reason: "Only the owner can change this job", onSelect }]} />, container);
  try {
    fireEvent.click(getByRole(container, "button", { name: "More for Digest" }));
    const item = getByRole(container, "menuitem", { name: "Delete" });
    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.title).toBe("Only the owner can change this job");
  } finally {
    dispose();
    container.remove();
  }
});

it("opens from the trigger with the arrow keys and moves with Home, End and the arrows", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const dispose = render(() => <ActionMenu label="More" class="" trigger="More"
    items={["One", "Two", "Three"].map((label) => ({ label, detail: label === "One" ? "More context" : undefined, onSelect: () => {} }))} />, container);
  try {
    const trigger = getByRole(container, "button", { name: "More" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    const items = () => within(getByRole(container, "menu")).getAllByRole("menuitem");
    expect(document.activeElement).toBe(items()[2]);
    fireEvent.keyDown(items()[2]!, { key: "Home" });
    expect(document.activeElement).toBe(items()[0]);
    const first = getByRole(container, "menuitem", { name: "One" });
    expect(first.textContent).toBe("OneMore context");
    expect(first.getAttribute("aria-description")).toBe("More context");
    fireEvent.keyDown(items()[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items()[2]);
    fireEvent.keyDown(items()[2]!, { key: "Escape" });
    expect(queryByRole(container, "menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(items()[0]!, { key: "End" });
    expect(document.activeElement).toBe(items()[2]);
  } finally {
    dispose();
    container.remove();
  }
});
