// @vitest-environment jsdom
import { fireEvent, getAllByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, test } from "vitest";
import { PrivateItemsToggle } from "./PrivateItemsToggle";

afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

test("every eye flips the one setting, so the Dashboards view and the Jobs panel stay together", () => {
  const dispose = render(() => <><PrivateItemsToggle /><PrivateItemsToggle /></>, document.body);
  try {
    const [first, second] = getAllByRole(document.body, "button", { name: "Show other users’ private items" });
    expect([first.getAttribute("aria-pressed"), second.getAttribute("aria-pressed")]).toEqual(["false", "false"]);
    expect(first.querySelector(".lucide-eye-off")).not.toBeNull();
    fireEvent.click(first);
    expect([first.getAttribute("aria-pressed"), second.getAttribute("aria-pressed")]).toEqual(["true", "true"]);
    expect(second.querySelector(".lucide-eye")).not.toBeNull();
    fireEvent.click(second);
    expect([first.getAttribute("aria-pressed"), second.getAttribute("aria-pressed")]).toEqual(["false", "false"]);
  } finally { dispose(); }
});
