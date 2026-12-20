// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getByRole, queryByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";

const m = vi.hoisted(() => ({ refreshMcpCatalogIcon: vi.fn(), fetchMcpCatalog: vi.fn(), addMcpCatalogServer: vi.fn(), updateMcpCatalogServer: vi.fn(), removeMcpCatalogServer: vi.fn(), sessionPending: false, gatewayParam: undefined as string | undefined, tab: undefined as string | undefined, role: undefined as string | undefined, fetchAdminTopExtensions: vi.fn() }));
vi.mock("../../api/mcp-servers", async () => ({ ...m, iconRefreshOutcome: (await vi.importActual<typeof import("../../api/mcp-servers")>("../../api/mcp-servers")).iconRefreshOutcome, refreshMcpServerIcon: vi.fn(), ICON_REFRESH_UNCERTAIN: "uncertain", mcpDisplayName: (name: string, title?: string) => title || name }));
vi.mock("@solidjs/router", () => ({
  A: (props: Record<string, unknown>) => <a {...props} />,
  useLocation: () => ({ pathname: "/admin/mcp-servers", search: "" }),
  useParams: () => ({ tab: m.tab }),
  useSearchParams: () => [m.gatewayParam === undefined ? {} : { gateway: m.gatewayParam }, vi.fn()],
}));
vi.mock("../../auth/client", () => ({ useSession: () => () => ({ isPending: m.sessionPending, data: m.role ? { user: { id: "s", role: m.role } } : null }) }));
vi.mock("../../api/top-extensions", () => ({ fetchAdminTopExtensions: m.fetchAdminTopExtensions }));
vi.mock("../../api/gateway", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../api/gateway")>()), fetchGatewayList: vi.fn().mockResolvedValue({ state: "unavailable" }) }));

const { fetchGatewayList } = await import("../../api/gateway");
const { default: AdminMcpServersPage } = await import("./McpServers");
const { loadCapabilities, resetCapabilitiesForTests, setCapabilitiesForTests } = await import("../../lib/capabilities");
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

describe("AdminMcpServersPage", () => {
  let dispose: () => void;
  beforeEach(() => setCapabilitiesForTests({ extensions: { mcp: true } }));
  afterEach(() => { dispose?.(); document.body.innerHTML = ""; vi.clearAllMocks(); m.sessionPending = false; m.gatewayParam = undefined; m.role = undefined; m.tab = undefined; vi.unstubAllGlobals(); resetCapabilitiesForTests(); });

  async function mount(servers = [{ name: "linear", url: "https://mcp.linear.app/mcp", displayName: "Linear", description: "Issues" }]) {
    m.fetchMcpCatalog.mockResolvedValue(servers);
    const container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <AdminMcpServersPage />, container);
    await flush();
    return container;
  }
  const row = (container: HTMLElement) => within(getByRole(container, "listitem", { name: "Linear" }));
  const openMenu = (container: HTMLElement, name = "Linear") =>
    getByRole(container, "button", { name: `Actions for ${name}` }).click();
  const selectAction = (container: HTMLElement, label: string, name?: string) => {
    openMenu(container, name);
    getByRole(container, "menuitem", { name: label }).click();
  };
  const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };

  it("hides cached rows once MCP is not installed, so they send no write", async () => {
    const container = await mount();
    expect(queryByRole(container, "listitem", { name: "Linear" })).not.toBeNull();
    setCapabilitiesForTests({ extensions: { mcp: false } });
    await flush();
    expect(queryByRole(container, "listitem", { name: "Linear" })).toBeNull();
    expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent === "Remove")).toBe(false);
  });

  it("hides cached rows when a later capability read fails", async () => {
    const container = await mount();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 500 })));
    await loadCapabilities().catch(() => undefined);
    await flush();
    expect(container.textContent).toContain("Retry");
    expect(queryByRole(container, "listitem", { name: "Linear" })).toBeNull();
  });

  it("retries gateway discovery without reading the local catalog", async () => {
    m.gatewayParam = "missing";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 500 })));
    await loadCapabilities().catch(() => undefined);
    const container = await mount();
    expect(container.textContent).toContain("Linked gateways are not available on this gateway.");
    const reads = vi.mocked(fetchGatewayList).mock.calls.length;
    getByRole(container, "button", { name: "Retry" }).click();
    await flush();
    expect(fetchGatewayList).toHaveBeenCalledTimes(reads + 1);
    expect(m.fetchMcpCatalog).not.toHaveBeenCalled();
  });

  it("opens Visibility help on hover, focus and tap and closes it with Escape", async () => {
    m.role = "superadmin";
    m.tab = "visibility";
    setCapabilitiesForTests({ multiUser: true, extensions: {} });
    m.fetchAdminTopExtensions.mockResolvedValue({
      mcp: [], extensions: [], system: { mcp: [], extensions: [] },
      candidates: { extensions: [], mcp: [
        { url: "https://one.test/mcp", displayName: "One", agentCount: 6, source: { shared: true, agents: [] } },
        { url: "https://two.test/mcp", displayName: "Two", agentCount: 1, source: { shared: false, agents: ["Pom"] } },
      ] },
    });
    const container = await mount();
    expect(container.textContent).toContain("Shared · used by 6 agents");
    expect(container.textContent).toContain("Pom’s mcp.json · used by 1 agent");
    expect(m.fetchMcpCatalog).not.toHaveBeenCalled();
    const help = getByRole(container, "button", { name: "What these mean" });
    fireEvent.mouseEnter(help.parentElement!);
    const tooltip = getByRole(container, "tooltip");
    expect(tooltip.textContent).toContain("What’s listed");
    expect(tooltip.textContent).toContain("Shared servers, plus HTTP servers in each agent’s mcp.json.");
    fireEvent.mouseLeave(help.parentElement!);
    expect(queryByRole(container, "tooltip")).toBeNull();
    help.focus();
    expect(getByRole(container, "tooltip")).toBeTruthy();
    fireEvent.keyDown(help, { key: "Escape" });
    expect(queryByRole(container, "tooltip")).toBeNull();
    fireEvent.click(help);
    expect(getByRole(container, "tooltip")).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(queryByRole(container, "tooltip")).toBeNull();
  });

  it("opens the Add MCP server dialog with the URL focused and closes it with Escape, Cancel or backdrop", async () => {
    const container = await mount();
    expect(queryByRole(container, "textbox", { name: "Server URL" })).toBeNull();
    const open = () => {
      getByRole(container, "button", { name: "Add server" }).click();
      return getByRole(container, "dialog", { name: "Add MCP server" });
    };
    const dialog = open();
    expect(container.textContent).toContain("Remote MCP servers that every agent on this computer can turn on. Each agent connects its account from its Extensions panel.");
    expect(dialog.textContent).toContain("Every agent on this computer can turn it on. Each one connects its account from its Extensions panel.");
    await flush();
    expect(document.activeElement).toBe(getByRole(dialog, "textbox", { name: "Server URL" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(queryByRole(container, "dialog")).toBeNull();
    getByRole(open(), "button", { name: "Cancel" }).click();
    expect(queryByRole(container, "dialog")).toBeNull();
    fireEvent.mouseDown(open().parentElement!);
    expect(queryByRole(container, "dialog")).toBeNull();
  });

  it("adds from the empty state, stays open while saving, then closes and loads the new list", async () => {
    const container = await mount([]);
    const empty = getByRole(container, "heading", { name: "No MCP servers yet" });
    getByRole(empty.parentElement!, "button", { name: "Add server" }).click();
    const dialog = getByRole(container, "dialog", { name: "Add MCP server" });
    const url = getByRole<HTMLInputElement>(dialog, "textbox", { name: "Server URL" });
    type(url, "https://x.test/mcp");
    type(getByRole<HTMLInputElement>(dialog, "textbox", { name: /^Name/ }), "X");
    const save = Promise.withResolvers<object>();
    m.addMcpCatalogServer.mockReturnValueOnce(save.promise);
    m.fetchMcpCatalog.mockResolvedValueOnce([{ name: "x", url: "https://x.test/mcp", displayName: "X" }]);
    getByRole(dialog, "button", { name: "Add server" }).click();
    expect(m.addMcpCatalogServer).toHaveBeenCalledWith({ url: "https://x.test/mcp", displayName: "X", description: "" }, undefined);
    url.blur();
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(document.activeElement).toBe(url);
    fireEvent.keyDown(url, { key: "Escape" });
    fireEvent.mouseDown(dialog.parentElement!);
    expect(getByRole(container, "dialog")).toBe(dialog);
    save.resolve({});
    await flush();
    expect(queryByRole(container, "dialog")).toBeNull();
    expect(getByRole(container, "list", { name: "Shared servers" })).toBeTruthy();
    expect(container.textContent).toContain("https://x.test/mcp");
    getByRole(container, "button", { name: "Add server" }).click();
    expect(getByRole<HTMLInputElement>(container, "textbox", { name: "Server URL" }).value).toBe("");
  });

  it("keeps the immutable URL and draft in the Edit dialog after a save error", async () => {
    const container = await mount();
    getByRole(container, "button", { name: "Actions for Linear" }).click();
    getByRole(container, "menuitem", { name: "Edit" }).click();
    const edit = within(getByRole(container, "dialog", { name: "Edit Linear" }));
    const url = edit.getByRole<HTMLInputElement>("textbox", { name: "Server URL" });
    expect(url.readOnly).toBe(true);
    expect(url.value).toBe("https://mcp.linear.app/mcp");
    expect(edit.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("Linear");
    const description = edit.getByRole<HTMLInputElement>("textbox", { name: "Description" });
    expect(description.value).toBe("Issues");
    fireEvent.input(description, { target: { value: "Updated issues" } });
    m.updateMcpCatalogServer.mockRejectedValueOnce(new Error("Couldn’t save changes"));
    edit.getByRole("button", { name: "Save" }).click();
    await flush();
    expect(m.updateMcpCatalogServer).toHaveBeenCalledWith("linear", { displayName: "Linear", description: "Updated issues" }, undefined);
    expect(edit.getByRole("alert").textContent).toContain("Couldn’t save changes");
    expect(description.value).toBe("Updated issues");
  });
  it("lists, edits and removes catalog servers", async () => {
    const container = await mount();
    expect(container.textContent).toContain("Linear");
    expect(container.textContent).toContain("https://mcp.linear.app/mcp");
    expect(container.textContent).toContain("Issues");

    m.updateMcpCatalogServer.mockResolvedValue({ name: "linear", url: "https://mcp.linear.app/mcp", displayName: "Lin", description: "Issues" });
    selectAction(container, "Edit");
    const edit = within(getByRole(container, "dialog", { name: "Edit Linear" }));
    type(edit.getByRole<HTMLInputElement>("textbox", { name: "Name" }), "Lin");
    edit.getByRole("button", { name: "Save" }).click();
    await flush();
    expect(queryByRole(container, "dialog")).toBeNull();
    expect(m.updateMcpCatalogServer).toHaveBeenCalledWith("linear", { displayName: "Lin", description: "Issues" }, undefined);
    expect(container.textContent).toContain("Lin");

    m.removeMcpCatalogServer.mockResolvedValue(undefined);
    selectAction(container, "Remove", "Lin");
    const removal = within(getByRole(container, "alertdialog", { name: "Remove Lin for every agent?" }));
    expect(removal.getByText("It stops on every agent on this computer, and their connections to it end.")).toBeTruthy();
    expect(m.removeMcpCatalogServer).not.toHaveBeenCalled();
    removal.getByRole("button", { name: "Remove" }).click();
    await flush();
    expect(m.removeMcpCatalogServer).toHaveBeenCalledWith("linear", undefined);
    expect(getByRole(container, "heading", { name: "No MCP servers yet" })).toBeTruthy();
  });

  it("refreshes a catalog row icon with inline feedback", async () => {
    const container = await mount();
    const refresh = Promise.withResolvers<{ status: string; server: object }>();
    m.refreshMcpCatalogIcon.mockReturnValue(refresh.promise);
    selectAction(container, "Refresh icon");
    openMenu(container);
    expect(getByRole(container, "menuitem", { name: "Refreshing…" }).getAttribute("aria-disabled")).toBe("true");
    refresh.resolve({ status: "updated", server: { name: "linear", url: "https://mcp.linear.app/mcp", iconUrl: "https://linear.test/new.png" } });
    await flush();
    expect(m.refreshMcpCatalogIcon).toHaveBeenCalledWith("linear", undefined);
    expect(row(container).getByRole("status").textContent).toBe("Icon updated");
    expect(getByRole(container, "listitem", { name: "Linear" }).querySelector("img")?.getAttribute("src")).toBe("https://linear.test/new.png");
  });

  it.each([
    ["unchanged", "No new icon found; kept the current one"],
    ["not_connected", "This server needs sign-in; its own icon is captured the next time an agent connects."],
  ])("shows the %s result and replaces the returned row icon", async (status, expected) => {
    const container = await mount();
    m.refreshMcpCatalogIcon.mockResolvedValue({ status, server: { name: "linear", url: "https://mcp.linear.app/mcp", iconUrl: "https://linear.test/favicon.png" } });
    selectAction(container, "Refresh icon");
    await flush();
    expect(row(container).getByRole("status").textContent).toBe(expected);
    expect(getByRole(container, "listitem", { name: "Linear" }).querySelector("img")?.getAttribute("src")).toBe("https://linear.test/favicon.png");
  });

  it.each([
    [{ status: "unreachable", error: "MCP server status timed out" }],
    [{ status: "unchanged", error: "MCP server status timed out" }],
  ])("reports a timed-out refresh as a row error, never as no new icon (%o)", async (response) => {
    const container = await mount();
    m.refreshMcpCatalogIcon.mockResolvedValue({ ...response, server: { name: "linear", url: "https://mcp.linear.app/mcp" } });
    selectAction(container, "Refresh icon");
    await flush();
    expect(row(container).getByRole("alert").textContent).toContain("MCP server status timed out");
    expect(container.textContent).not.toContain("No new icon found");
  });

  it("reports a failed icon save as a row error, never as updated", async () => {
    const container = await mount();
    m.refreshMcpCatalogIcon.mockResolvedValue({ status: "save_failed", error: "disk full", server: { name: "linear", url: "https://mcp.linear.app/mcp" } });
    selectAction(container, "Refresh icon");
    await flush();
    expect(row(container).getByRole("alert").textContent).toContain("Couldn't save the new icon: disk full");
    expect(container.textContent).not.toContain("Icon updated");
  });

  it("reports a refresh error on its row and allows retry", async () => {
    const container = await mount();
    m.refreshMcpCatalogIcon.mockRejectedValue(new Error("Icon lookup timed out"));
    selectAction(container, "Refresh icon");
    await flush();
    expect(row(container).getByRole("alert").textContent).toBe("Icon lookup timed out");
    openMenu(container);
    expect(getByRole(container, "menuitem", { name: "Refresh icon" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps the dialog open with the add error and preserves the draft", async () => {
    const container = await mount();
    m.addMcpCatalogServer.mockRejectedValueOnce(new Error("Superadmin access required"));
    getByRole(container, "button", { name: "Add server" }).click();
    const dialog = getByRole(container, "dialog", { name: "Add MCP server" });
    const url = getByRole<HTMLInputElement>(dialog, "textbox", { name: "Server URL" });
    type(url, "https://x.test/mcp");
    getByRole(dialog, "button", { name: "Add server" }).click();
    await flush();
    expect(getByRole(dialog, "alert").textContent).toContain("Superadmin access required");
    expect(url.value).toBe("https://x.test/mcp");
    expect(getByRole<HTMLButtonElement>(dialog, "button", { name: "Add server" }).disabled).toBe(false);
  });

  it("shows neutral text and no form or catalog read when the mcp extension is off", async () => {
    setCapabilitiesForTests({ extensions: {} });
    const container = await mount();
    expect(m.fetchMcpCatalog).not.toHaveBeenCalled();
    expect(getByRole(container, "heading", { name: "Install the MCP extension first" })).toBeTruthy();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[aria-label="Server URL"]')).toBeNull();
  });

  it("shows no form and reads no catalog while the capabilities are not known", async () => {
    m.sessionPending = true;
    const container = await mount();
    expect(m.fetchMcpCatalog).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="Server URL"]')).toBeNull();
  });
});
