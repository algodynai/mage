// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { createDiscardPrompt } from "./discard";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

function mount(description?: string) {
  const leave = vi.fn();
  dispose = render(() => {
    const discard = createDiscardPrompt(() => true, "Discard this new agent?", description);
    return <><button onClick={() => discard.request(leave)}>Leave</button><discard.Dialog /></>;
  }, document.body);
  fireEvent.click(getByRole(document.body, "button", { name: "Leave" }));
  return leave;
}

it("explains what discarding means when given a description", () => {
  mount("Nothing has been created yet. What you typed is lost.");
  const dialog = getByRole(document.body, "alertdialog", { name: "Discard this new agent?" });
  expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
  expect(dialog.textContent).toContain("Nothing has been created yet. What you typed is lost.");
});

it("shows only the title without a description, and still discards on confirm", () => {
  const leave = mount();
  const dialog = getByRole(document.body, "alertdialog", { name: "Discard this new agent?" });
  expect(dialog.getAttribute("aria-describedby")).toBeNull();
  fireEvent.click(getByRole(dialog, "button", { name: "Discard" }));
  expect(leave).toHaveBeenCalledTimes(1);
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
});
