// @vitest-environment jsdom
import { fireEvent, getByRole, getByText } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, test } from "vitest";
import { PanelViewSwitch } from "./PanelViewSwitch";

afterEach(() => document.body.replaceChildren());

test("arrow keys move between views and focus the chosen tab, with the trailing slot beside the tabs", () => {
  const dispose = render(() => {
    const [value, setValue] = createSignal<"files" | "dashboards">("files");
    return <PanelViewSwitch label="Show" panelId="p" views={[{ id: "files", label: "Files" }, { id: "dashboards", label: "Dashboards" }]}
      value={value()} onChange={setValue} trailing={<button type="button">Eye</button>} />;
  }, document.body);
  try {
    const files = getByRole(document.body, "tab", { name: "Files" });
    const dashboards = getByRole(document.body, "tab", { name: "Dashboards" });
    expect(getByRole(document.body, "tablist", { name: "Show" })).toBeTruthy();
    expect([files.getAttribute("aria-selected"), files.tabIndex, dashboards.tabIndex]).toEqual(["true", 0, -1]);
    fireEvent.keyDown(files, { key: "ArrowRight" });
    expect(dashboards.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(dashboards);
    fireEvent.keyDown(dashboards, { key: "ArrowRight" });
    expect(files.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(files, { key: "End" });
    expect(dashboards.getAttribute("aria-selected")).toBe("true");
    expect(getByText(document.body, "Eye")).toBeTruthy();
  } finally { dispose(); }
});

test("renders an optional per-view extra element inside the tab after the label", () => {
  const dispose = render(() => {
    const [value, setValue] = createSignal<"extensions" | "connections">("extensions");
    return <PanelViewSwitch label="Show" panelId="p" value={value()} onChange={setValue} views={[
      { id: "extensions", label: "Extensions" },
      { id: "connections", label: "Connections", extra: <><span class="dot" aria-hidden="true" />{" "}<span class="vh">(1 needs reconnecting)</span></> },
    ]} />;
  }, document.body);
  try {
    const connections = getByRole(document.body, "tab", { name: "Connections (1 needs reconnecting)" });
    expect(connections.textContent).toBe("Connections (1 needs reconnecting)");
    expect(connections.querySelector(".dot")?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.keyDown(getByRole(document.body, "tab", { name: "Extensions" }), { key: "ArrowRight" });
    expect(connections.getAttribute("aria-selected")).toBe("true");
  } finally { dispose(); }
});
