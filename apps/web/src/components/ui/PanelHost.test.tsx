import { fireEvent, getByRole, getByText, queryByRole, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { expect, it } from "vitest";
import { createPanelHost, PanelButtons, PanelSurface, type PanelDefinition } from "./PanelHost";

function mount(phone = false) {
  const root = document.createElement("div");
  document.body.append(root);
  const [dirty, setDirty] = createSignal(false);
  const memory = { id: "memory", label: "Memory", title: () => "What Pilot remembers", icon: () => null, content: () => "Remember to inspect the roof." };
  const settings = { id: "settings", label: "Settings", title: () => "Pilot settings", icon: () => null, content: () => <input aria-label="Agent name" />, dirty, attention: () => "Device disconnected" };
  const [panels, setPanels] = createSignal<PanelDefinition[]>([memory, settings]);
  const dispose = render(() => {
    const host = createPanelHost(panels);
    return <><PanelButtons host={host} phone={phone} /><PanelSurface host={host} phone={phone} /><host.Dialog /></>;
  }, root);
  return {
    root,
    setDirty,
    removeSettings: () => setPanels([memory]),
    dispose: () => { dispose(); root.remove(); },
  };
}

it("switches between panels, returns to the last panel from either shortcut, and closes removed panels", () => {
  const { root, removeSettings, dispose } = mount();
  try {
    const memory = getByRole(root, "button", { name: "Memory" });
    const settings = getByRole(root, "button", { name: "Settings, needs attention" });
    fireEvent.pointerOver(settings);
    expect(getByText(getByRole(document.body, "tooltip"), "Device disconnected")).toBeTruthy();
    fireEvent.pointerOut(settings);
    memory.click();
    expect(memory.getAttribute("aria-pressed")).toBe("true");
    settings.click();
    expect(memory.getAttribute("aria-pressed")).toBe("false");
    expect(queryByRole(root, "region", { name: "Memory" })).toBeNull();
    expect(settings.getAttribute("aria-pressed")).toBe("true");
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      fireEvent.keyDown(window, { key: ".", ...modifier });
      expect(queryByRole(root, "region", { name: "Settings" })).toBeNull();
      fireEvent.keyDown(window, { key: ".", ...modifier });
      expect(getByRole(root, "region", { name: "Settings" })).toBeTruthy();
    }
    removeSettings();
    expect(queryByRole(root, "region", { name: "Settings" })).toBeNull();
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    expect(getByRole(root, "region", { name: "Memory" })).toBeTruthy();
  } finally { dispose(); }
});

it("keeps a dirty panel open until the user chooses Discard", () => {
  const { root, setDirty, dispose } = mount();
  try {
    const settings = getByRole(root, "button", { name: "Settings, needs attention" });
    const memory = getByRole(root, "button", { name: "Memory" });
    settings.click();
    setDirty(true);
    const dialog = () => within(getByRole(document.body, "alertdialog", { name: "Discard unsaved changes?" }));
    for (const attempt of [
      () => memory.click(),
      () => settings.click(),
      () => getByRole(root, "button", { name: "Close panel" }).click(),
      () => fireEvent.keyDown(getByRole(root, "textbox", { name: "Agent name" }), { key: "Escape" }),
      () => fireEvent.keyDown(window, { key: ".", ctrlKey: true }),
    ]) {
      attempt();
      dialog().getByRole("button", { name: "Keep editing" }).click();
      expect(getByRole(root, "region", { name: "Settings" })).toBeTruthy();
    }
    memory.click();
    dialog().getByRole("button", { name: "Discard" }).click();
    expect(getByRole(root, "region", { name: "Memory" })).toBeTruthy();
  } finally { dispose(); }
});

it("shows only registered phone tabs and aggregates their attention in the toolbar", () => {
  const { root, removeSettings, dispose } = mount(true);
  try {
    const tools = getByRole(root, "button", { name: "Agent tools, needs attention" });
    tools.click();
    expect(getByRole(root, "tab", { name: "Memory", selected: true })).toBeTruthy();
    const settings = getByRole(root, "tab", { name: "Settings" });
    settings.focus();
    settings.click();
    expect(getByRole(root, "tab", { name: "Settings", selected: true })).toBe(settings);
    expect(document.activeElement).toBe(settings);
    fireEvent.keyDown(settings, { key: "Escape" });
    expect(document.activeElement).toBe(tools);
    tools.click();
    removeSettings();
    getByRole(root, "button", { name: "Agent tools" }).click();
    expect(within(getByRole(root, "tablist")).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Memory"]);
  } finally { dispose(); }
});

it.each([false, true])("shows a back button for a nested view and goes back before closing (phone %s)", (phone) => {
  const root = document.createElement("div");
  document.body.append(root);
  const [nested, setNested] = createSignal(true);
  const [dirty, setDirty] = createSignal(true);
  const panel: PanelDefinition = {
    id: "extensions", label: "Extensions", title: () => "All extensions", icon: () => null, dirty,
    back: () => nested() ? { label: "Connections", run: () => { setDirty(false); setNested(false); } } : undefined,
    content: () => <input aria-label="API key" />,
  };
  const dispose = render(() => {
    const host = createPanelHost(() => [panel]);
    return <><PanelButtons host={host} phone={phone} /><PanelSurface host={host} phone={phone} /><host.Dialog /></>;
  }, root);
  try {
    getByRole(root, "button", { name: phone ? "Agent tools" : "Extensions" }).click();
    expect(queryByRole(root, "heading", { name: "All extensions" })).toBeNull();
    const dialog = () => within(getByRole(document.body, "alertdialog", { name: "Discard unsaved changes?" }));
    getByRole(root, "button", { name: "Connections" }).click();
    dialog().getByRole("button", { name: "Keep editing" }).click();
    fireEvent.keyDown(getByRole(root, "textbox", { name: "API key" }), { key: "Escape" });
    dialog().getByRole("button", { name: "Discard" }).click();
    expect(queryByRole(root, "button", { name: "Connections" })).toBeNull();
    expect(queryByRole(document.body, "alertdialog")).toBeNull();
    if (!phone) expect(getByRole(root, "heading", { name: "All extensions" })).toBeTruthy();
    fireEvent.keyDown(getByRole(root, "textbox", { name: "API key" }), { key: "Escape" });
    expect(queryByRole(root, "region", { name: "Extensions" })).toBeNull();
  } finally { dispose(); root.remove(); }
});

it.each([false, true])("opens a quiet panel only from the page, without a button or a key, phone %s", (phone) => {
  const root = document.createElement("div");
  document.body.append(root);
  const [full, setFull] = createSignal(false);
  const device: PanelDefinition = { id: "device", label: "Device access", title: () => "Device access", icon: () => null,
    content: () => "Ask every time", quiet: true, warningLabel: () => full() ? "Full access" : undefined };
  const board: PanelDefinition = { id: "board", label: "Board", title: () => "Board", icon: () => null, content: () => "Three cards",
    named: true, bare: true };
  let host!: ReturnType<typeof createPanelHost>;
  const dispose = render(() => {
    host = createPanelHost(() => [device, board]);
    return <><PanelButtons host={host} phone={phone} /><PanelSurface host={host} phone={phone} /></>;
  }, root);
  const view = within(root);
  try {
    expect(view.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Board"]);
    if (!phone) expect(view.getByRole("button", { name: "Board" }).textContent).toBe("Board");
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    expect(view.getByRole("region", { name: "Board" })).toBeTruthy();
    if (phone) {
      // The page draws the only row, so the app adds the close button alone.
      expect(view.queryByRole("tab")).toBeNull();
      expect(view.queryByRole("tabpanel")).toBeNull();
      expect(view.queryByRole("heading")).toBeNull();
      expect(view.getByRole("button", { name: "Close panel" })).toBeTruthy();
    } else {
      expect(view.queryByRole("heading")).toBeNull();
      expect(view.queryByRole("button", { name: "Close panel" })).toBeNull();
    }
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    expect(view.queryByRole("region")).toBeNull();
    host.open("device");
    expect(view.getByRole("region", { name: "Device access" })).toBeTruthy();
    expect(view.queryByRole("tab")).toBeNull();
    expect(view.getByRole("heading", { name: "Device access" })).toBeTruthy();
    // The last open panel was quiet, so the key does not bring it back.
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    fireEvent.keyDown(window, { key: ".", metaKey: true });
    expect(view.getByRole("region", { name: "Board" })).toBeTruthy();
    setFull(true);
    if (!phone) expect(view.getByRole("button", { name: "Device access, Full access" })).toBeTruthy();
  } finally { dispose(); root.remove(); }
});

it("opens the named panel from the phone button while a quiet panel is open", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const device: PanelDefinition = { id: "device", label: "Device access", title: () => "Device access", icon: () => null,
    content: () => "Ask every time", quiet: true };
  const board: PanelDefinition = { id: "board", label: "Board", title: () => "Board", icon: () => null, content: () => "Three cards",
    named: true };
  let host!: ReturnType<typeof createPanelHost>;
  const dispose = render(() => {
    host = createPanelHost(() => [device, board]);
    return <><PanelButtons host={host} phone /><PanelSurface host={host} phone /></>;
  }, root);
  const view = within(root);
  try {
    host.open("device");
    const button = view.getByRole("button", { name: "Board" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.click();
    expect(view.getByRole("region", { name: "Board" })).toBeTruthy();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    expect(view.queryByRole("region")).toBeNull();
  } finally { dispose(); root.remove(); }
});
