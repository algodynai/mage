// @vitest-environment jsdom
import { fireEvent, getByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { expect, it } from "vitest";
import { SearchPicker } from "./SearchPicker";

it.each([false, true])("shows the appropriate empty state with a custom slot set to %s", (custom) => {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SearchPicker label="Provider" placeholder="Select a provider" searchLabel="Search providers"
    groups={(query) => query ? [] : [{ id: "providers", rows: [{ id: "openrouter", value: "openrouter", content: "OpenRouter" }] }]}
    empty={custom ? (query) => <p role="status">No provider matches {query}.</p> : undefined} onSelect={() => {}} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: "Provider: Select a provider" }));
    const search = getByRole(root, "combobox", { name: "Search providers" });
    fireEvent.input(search, { target: { value: "missing" } });
    expect(getByRole(root, "status").textContent).toBe(custom ? "No provider matches missing." : "No matches. Change the search text.");
  } finally {
    dispose();
    root.remove();
  }
});
