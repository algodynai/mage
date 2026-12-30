// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { render } from "solid-js/web";
import { createStore } from "solid-js/store";
import { createFakePopup } from "../remote-gateway.fixture";
import { getByLabelText, getByRole, queryByRole } from "@testing-library/dom";
import { createExtensionsView } from "../components/chat/extensions-view";
import { useRequester } from "../lib/requester";
import { showToast, ToastHost } from "../lib/toast";

const route = createStore({ agentId: "scribe", serverName: "docs" });

const { refreshMcpServerIconMock, saveMcpServerLabelMock, setSharedMcpServerMock, fetchMcpServersMock, fetchMcpServerConfigMock, saveMcpServerConfigMock, removeMcpServerMock, disconnectMcpServerMock, useSessionMock } = vi.hoisted(() => ({
  refreshMcpServerIconMock: vi.fn(),
  saveMcpServerLabelMock: vi.fn(),
  setSharedMcpServerMock: vi.fn(),
  fetchMcpServersMock: vi.fn(),
  fetchMcpServerConfigMock: vi.fn(),
  saveMcpServerConfigMock: vi.fn(),
  removeMcpServerMock: vi.fn(),
  disconnectMcpServerMock: vi.fn(),
  useSessionMock: vi.fn(),
}));

vi.mock("../api/mcp-servers", async () => ({
  iconRefreshOutcome: (await vi.importActual<typeof import("../api/mcp-servers")>("../api/mcp-servers")).iconRefreshOutcome,
  refreshMcpCatalogIcon: vi.fn(),
  refreshMcpServerIcon: refreshMcpServerIconMock,
  mcpDisplayName: (name: string, title?: string) => title || name.charAt(0).toUpperCase() + name.slice(1),
  fetchMcpServersFast: fetchMcpServersMock,
  fetchMcpServer: fetchMcpServersMock,
  fetchMcpServerConfig: fetchMcpServerConfigMock,
  saveMcpServerConfig: saveMcpServerConfigMock,
  removeMcpServer: removeMcpServerMock,
  saveMcpServerLabel: saveMcpServerLabelMock,
  setSharedMcpServer: setSharedMcpServerMock,
  disconnectMcpServer: disconnectMcpServerMock,
}));
vi.mock("../auth/client", () => ({ useSession: useSessionMock }));
import { McpServerDetails } from "./McpServerDetails";

let container: HTMLElement;
let dispose: () => void;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const button = (label: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.startsWith(label));
const radio = (name: string) => getByRole(container, "radio", { name });
const openRemove = () => {
  getByRole(container, "button", { name: "More for Docs" }).click();
  getByRole(container, "menuitem", { name: "Remove from Scribe…" }).click();
  return getByRole(document.body, "alertdialog");
};
const refreshIconItem = () => {
  getByRole(container, "button", { name: "More for Docs" }).click();
  return getByRole(container, "menuitem", { name: "Refresh icon" }) as HTMLButtonElement;
};
const toast = (variant: "success" | "error") => document.querySelector(`[data-testid="toast-${variant}"]`)?.textContent ?? "";

const onChanged = vi.fn();
const toggleChange = vi.fn();
let toggleState: { checked: boolean; change: (next: boolean) => void } | undefined;

/** The settings view, with the properties that the Extensions panel gives it. */
function SettingsView() {
  const requester = useRequester(() => undefined);
  return <McpServerDetails panel={{
    get id() { return route[0].agentId; },
    get name() { return route[0].serverName; },
    gateway: undefined, agentName: "Scribe", requester, view: createExtensionsView(),
    toggle: () => toggleState, onChanged,
  }} />;
}

async function mount() {
  dispose = render(() => <><SettingsView /><ToastHost /></>, container);
  await tick(); await tick();
}

beforeEach(() => {
  vi.resetAllMocks();
  toggleState = undefined;
  route[1]({ agentId: "scribe", serverName: "docs" });
  useSessionMock.mockReturnValue(() => ({ isPending: false, data: { user: { id: "u" } } }));
  container = document.createElement("div");
  document.body.appendChild(container);
});
beforeEach(() => setCapabilitiesForTests({ multiUser: true }));
afterEach(resetCapabilitiesForTests);
afterEach(() => { dispose?.(); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("local MCP sign-in", () => {
  const authorizeUrl = "/api/mcp/oauth/authorize?agent=scribe&server=docs&scope=team";
  const pendingMessage = "Finish the sign-in in the new window.";
  let state: "disconnected" | "needs_reconnect" | "connected";
  const serverStatus = () => ({
    canConfigureTeam: true,
    servers: [{ name: "docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state, teamState: state, readOnly: false }],
  });
  const opened = (popup: ReturnType<typeof createFakePopup>) => {
    const url = new URL(popup.location.href);
    return url.pathname + url.search;
  };

  beforeEach(() => {
    setCapabilitiesForTests({ multiUser: false });
    state = "disconnected";
    fetchMcpServersMock.mockImplementation(async () => serverStatus());
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(serverStatus())));
  });

  it.each([
    { label: "Connect Docs", start: "disconnected" },
    { label: "Reconnect", start: "needs_reconnect" },
  ] as const)("opens $label in the OAuth window with the team scope", async ({ label, start }) => {
    state = start;
    const popup = createFakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    await mount();
    const here = window.location.href;

    button(label)!.click();

    await vi.waitFor(() => expect(popup.location.href).not.toBe(""));
    expect(opened(popup)).toBe(authorizeUrl);
    expect(window.location.href).toBe(here);
  });

  it("lets the user cancel and retry after closing the sign-in window", async () => {
    const popup = createFakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    await mount();

    button("Connect Docs")!.click();
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(popup.location.href).not.toBe(""));
    expect(container.textContent).toContain(pendingMessage);

    popup.close();
    button("Cancel")!.click();
    await vi.waitFor(() => expect(container.textContent).not.toContain(pendingMessage));
    const second = createFakePopup();
    vi.mocked(window.open).mockReturnValue(second as unknown as Window);
    button("Connect Docs")!.click();
    await vi.waitFor(() => expect(second.location.href).not.toBe(""));
    expect(container.textContent).toContain(pendingMessage);
  });

  it("shows Connected after the MCP callback returns", async () => {
    const popup = createFakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    await mount();
    button("Connect Docs")!.click();
    await vi.waitFor(() => expect(popup.location.href).not.toBe(""));
    state = "connected";

    window.dispatchEvent(new MessageEvent("message", {
      data: { type: "mage-oauth", extension: "mcp", server: "docs", success: true },
    }));

    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    expect(container.textContent).toContain("Connected");
    await vi.waitFor(() => expect(container.textContent).not.toContain(pendingMessage), { timeout: 5_000 });
  });

  it("keeps Connect available if the sign-in window cannot open", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    await mount();

    button("Connect Docs")!.click();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe("The browser blocked the sign-in window. Allow pop-ups for this page and try again.");
    expect(button("Connect Docs")?.disabled).toBe(false);
  });
});

describe("local MCP sign-in in the desktop app", () => {
  const providerUrl = "https://provider.example.test/authorize?state=abc";
  let state: "disconnected" | "needs_reconnect" | "connected";
  const serverStatus = () => ({
    canConfigureTeam: true,
    servers: [{ name: "docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state, teamState: state, readOnly: false }],
  });
  const starts: string[] = [];
  let answer: () => Response;

  beforeEach(() => {
    document.documentElement.setAttribute("data-mage-desktop", "");
    setCapabilitiesForTests({ multiUser: false });
    state = "disconnected";
    starts.length = 0;
    answer = () => Response.json({ authorizationUrl: providerUrl });
    fetchMcpServersMock.mockImplementation(async () => serverStatus());
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (!url.startsWith("/api/mcp/oauth/authorize")) return Response.json(serverStatus());
      starts.push(url);
      return answer();
    }));
  });
  afterEach(() => document.documentElement.removeAttribute("data-mage-desktop"));

  it.each([
    { label: "Connect Docs", start: "disconnected" },
    { label: "Reconnect", start: "needs_reconnect" },
  ] as const)("opens $label in the default browser, then shows the connection", async ({ label, start }) => {
    state = start;
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await mount();

    button(label)!.click();

    await vi.waitFor(() => expect(open.mock.calls).toEqual([[providerUrl, "_blank", "noopener,noreferrer"]]));
    expect(starts).toEqual(["/api/mcp/oauth/authorize?agent=scribe&server=docs&scope=team"]);
    expect(container.textContent).toContain("Finish sign-in in your browser…");
    expect(container.textContent).not.toContain("new window");
    expect(button("Waiting for sign-in…")?.disabled).toBe(true);
    expect(button("Cancel")).toBeDefined();
    state = "connected";
    await vi.waitFor(() => expect(container.textContent).not.toContain("Finish sign-in"), { timeout: 4_000 });
    expect(button("Disconnect")).toBeDefined();
    expect(button("Connect Docs") ?? button("Reconnect")).toBeUndefined();
  });

  it("asks to update an old MCP extension and opens no page", async () => {
    answer = () => ({ type: "opaqueredirect", ok: false, status: 0 }) as Response;
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await mount();

    button("Connect Docs")!.click();

    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe("Update the MCP extension, then try again."));
    expect(open).not.toHaveBeenCalled();
  });
});

describe("McpServerDetails", () => {
  it("connects, disconnects only the selected scope, and removes after confirmation", async () => {
    const server = { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state: "connected", personalState: "connected", teamState: "disconnected", readOnly: false };
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, servers: [server] });
    disconnectMcpServerMock.mockResolvedValue(undefined);
    removeMcpServerMock.mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ servers: [{ name: "docs", auth: "oauth", state: "disconnected" }] })));
    const popup = createFakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    await mount();

    button("Disconnect")!.click();
    await tick();
    expect(disconnectMcpServerMock).toHaveBeenCalledWith("scribe", "docs", "personal", undefined);
    radio("Whole team").click();
    await tick();
    button("Connect Docs")!.click();
    await vi.waitFor(() => expect(popup.location.href).not.toBe(""));
    const url = new URL(popup.location.href);
    expect(url.pathname + url.search).toBe("/api/mcp/oauth/authorize?agent=scribe&server=docs&scope=team");
    let dialog = openRemove();
    expect(dialog.textContent).toContain("deletes the extension from this agent for all users");
    expect(removeMcpServerMock).not.toHaveBeenCalled();
    getByRole(dialog, "button", { name: "Cancel" }).click();
    await tick();
    expect(queryByRole(document.body, "alertdialog")).toBeNull();
    onChanged.mockClear();
    dialog = openRemove();
    getByRole(dialog, "button", { name: "Remove" }).click();
    await tick();
    expect(removeMcpServerMock).toHaveBeenCalledWith("scribe", "docs", undefined);
    expect(onChanged).toHaveBeenCalled();
  });

  it("edits a non-OAuth server config as JSON and shows save errors", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, servers: [
      { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "static", state: "connected", readOnly: false },
    ] });
    fetchMcpServerConfigMock.mockResolvedValue({ name: "docs", type: "http", editable: true, config: { url: "https://docs.test/mcp", headers: { Authorization: "••••••••" } } });
    saveMcpServerConfigMock.mockResolvedValue({ name: "docs", type: "http", editable: true, config: { url: "https://new.test/mcp" } });
    await mount();
    const textarea = getByLabelText(container, "Configuration") as HTMLTextAreaElement;
    expect(textarea.value).toContain("••••••••");

    textarea.value = "{ nope";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    button("Save")!.click();
    await tick();
    expect(container.textContent).toContain("Invalid JSON");
    expect(saveMcpServerConfigMock).not.toHaveBeenCalled();

    textarea.value = '{"url":"https://new.test/mcp"}';
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    button("Save")!.click();
    await tick();
    expect(saveMcpServerConfigMock).toHaveBeenCalledWith("scribe", "docs", { url: "https://new.test/mcp" }, undefined);
    await vi.waitFor(() => expect(container.textContent).toContain("Saved"));
  });

  it("shows stdio configs read-only", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, servers: [{ name: "docs", type: "stdio", auth: "stdio", state: "connected", readOnly: true }] });
    fetchMcpServerConfigMock.mockResolvedValue({ name: "docs", type: "stdio", editable: false, config: { command: "node" } });
    await mount();
    expect(container.querySelector<HTMLTextAreaElement>("textarea")!.readOnly).toBe(true);
    expect(button("Save")).toBeUndefined();
    getByRole(container, "button", { name: "More for Docs" }).click();
    expect(queryByRole(container, "menuitem", { name: "Refresh icon" })).toBeNull();
  });

  it("hides Remove and Refresh icon from callers without agent management", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: false, servers: [
      { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state: "connected", personalState: "connected", teamState: "connected", readOnly: false },
    ] });
    await mount();
    expect(queryByRole(container, "heading", { name: "Docs" })).toBeTruthy();
    expect(queryByRole(container, "button", { name: "More for Docs" })).toBeNull();
  });

  it("shows Remove server to admins and surfaces a remove failure", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, servers: [
      { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state: "connected", personalState: "connected", teamState: "connected", readOnly: false },
    ] });
    removeMcpServerMock.mockRejectedValue(new Error("Only admins can remove this MCP server."));
    await mount();
    const dialog = openRemove();
    getByRole(dialog, "button", { name: "Remove" }).click();
    await tick();
    expect(document.body.textContent).toContain("Only admins can remove this MCP server.");
  });

  it("shows the connected account for the selected scope", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, servers: [
      { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state: "connected", personalState: "connected", teamState: "connected", personalAccount: "me@example.test", teamAccount: "team@example.test", readOnly: false },
    ] });
    await mount();
    expect(container.querySelector(".ext-account-state")?.textContent).toContain("Connected");
    expect(container.querySelector(".ext-account-name")?.textContent).toBe("me@example.test");
    radio("Whole team").click();
    await tick();
    expect(container.querySelector(".ext-account-name")?.textContent).toBe("team@example.test");
  });

  it("saves and clears the manual name and description for superadmins, collapsed by default", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, canEditLabels: true, servers: [
      { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "none", state: "connected", readOnly: false, manualLabel: { displayName: "Docs", description: "Mine" } },
    ] });
    fetchMcpServerConfigMock.mockResolvedValue({ name: "docs", type: "http", editable: true, config: {} });
    saveMcpServerLabelMock.mockResolvedValue(undefined);
    await mount();
    const details = getByRole(container, "button", { name: "Name and description" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    details.click();
    expect((getByLabelText(container, "Name", { selector: "input" }) as HTMLInputElement).value).toBe("Docs");
    const about = getByLabelText(container, "Description", { selector: "input" }) as HTMLInputElement;
    about.value = "";
    about.dispatchEvent(new Event("input", { bubbles: true }));
    button("Save")!.click();
    await tick();
    expect(saveMcpServerLabelMock).toHaveBeenCalledWith("scribe", "docs", { displayName: "Docs", description: "" }, undefined);
  });

  it("hides the label form from non-superadmins, including admins", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, canEditLabels: false, servers: [
      { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "none", state: "connected", readOnly: false },
    ] });
    await mount();
    expect(queryByRole(container, "heading", { name: "Docs" })).toBeTruthy();
    expect(queryByRole(container, "button", { name: "Name and description" })).toBeNull();
  });

  it("offers the switch of a shared server, hides Remove and the config editor", async () => {
    fetchMcpServersMock.mockResolvedValue({ canConfigureTeam: true, servers: [
      { name: "docs", type: "http", url: "https://docs.test/mcp", auth: "none", state: "disconnected", readOnly: true, shared: true, enabled: false },
    ] });
    toggleState = { checked: false, change: toggleChange };
    await mount();
    expect(queryByRole(container, "button", { name: "More for Docs" })).toBeNull();
    expect(queryByRole(container, "button", { name: "Name and description" })).toBeNull();
    expect(fetchMcpServerConfigMock).not.toHaveBeenCalled();
    getByRole(container, "switch", { name: "Docs" }).click();
    expect(toggleChange).toHaveBeenCalledWith(true);
  });
});

it("refreshes a user HTTP icon immediately while live status still contains the old icon", async () => {
  const server = { name: "docs", type: "http", url: "https://docs.test/mcp", iconUrl: "https://old.test/icon.png", auth: "oauth", state: "connected", readOnly: false };
  fetchMcpServersMock.mockResolvedValue({ servers: [server], canConfigureTeam: true });
  const refresh = Promise.withResolvers<{ status: string; server: object }>();
  refreshMcpServerIconMock.mockReturnValue(refresh.promise);
  await mount();
  refreshIconItem().click();
  expect(refreshIconItem().getAttribute("aria-disabled")).toBe("true");
  refresh.resolve({ status: "updated", server: { ...server, iconUrl: "https://new.test/icon.png" } });
  await tick();
  expect(refreshMcpServerIconMock).toHaveBeenCalledWith("scribe", "docs", undefined);
  expect(toast("success")).toContain("Icon updated");
  expect(container.querySelector(".ext-settings-logo img")?.getAttribute("src")).toBe("https://new.test/icon.png");
});

it.each([
  ["unchanged", "No new icon found; kept the current one"],
  ["not_connected", "Connect this server first, then refresh the icon"],
  ["not_saved", "This server is edited by hand, so its icon isn't saved."],
])("explains the %s refresh result", async (status, expected) => {
  const server = { name: "docs", type: "http", auth: "oauth", state: "disconnected", readOnly: false };
  fetchMcpServersMock.mockResolvedValue({ servers: [server] });
  refreshMcpServerIconMock.mockResolvedValue({ status, server });
  await mount();
  refreshIconItem().click();
  await tick();
  expect(toast("success")).toContain(expected);
});

it("shows a timed-out refresh as an error, never as no new icon, and updates the status line", async () => {
  fetchMcpServersMock.mockResolvedValue({ servers: [{ name: "docs", type: "http", auth: "none", state: "connected", readOnly: false }] });
  refreshMcpServerIconMock.mockResolvedValue({ status: "unchanged", server: { name: "docs", type: "http", auth: "none", state: "unreachable", error: "MCP server status timed out", readOnly: false } });
  await mount();
  refreshIconItem().click();
  await tick();
  expect(toast("error")).toContain("MCP server status timed out");
  expect(document.body.textContent).not.toContain("No new icon found");
  expect(container.textContent).not.toContain("Connected");
});

it("clears the Unreachable status when a retry after a timeout succeeds", async () => {
  fetchMcpServersMock.mockResolvedValue({ servers: [{ name: "docs", type: "http", auth: "none", state: "connected", readOnly: false }] });
  refreshMcpServerIconMock.mockResolvedValueOnce({ status: "unreachable", error: "MCP server status timed out", server: { name: "docs", type: "http", auth: "none", state: "unreachable", error: "MCP server status timed out", readOnly: false } });
  await mount();
  refreshIconItem().click();
  await tick();
  expect(container.textContent).toContain("Unreachable");
  refreshMcpServerIconMock.mockResolvedValueOnce({ status: "updated", server: { name: "docs", type: "http", iconUrl: "https://new.test/icon.png", auth: "none", state: "connected", readOnly: false } });
  refreshIconItem().click();
  await tick();
  expect(toast("success")).toContain("Icon updated");
  expect(container.textContent).not.toContain("Unreachable");
  expect(document.querySelector('[data-testid="toast-error"]')).toBeNull();
});

it("shows a refresh failure as an alert and allows retry", async () => {
  fetchMcpServersMock.mockResolvedValue({ servers: [{ name: "docs", type: "http", auth: "oauth", state: "connected", readOnly: false }] });
  refreshMcpServerIconMock.mockRejectedValue(new Error("Server timed out"));
  await mount();
  refreshIconItem().click();
  await tick();
  expect(toast("error")).toContain("Server timed out");
  expect(refreshIconItem().getAttribute("aria-disabled")).toBeNull();
});


it("clears icon feedback and ignores a refresh that finishes after navigating away", async () => {
  const docs = { name: "docs", type: "http", iconUrl: "https://old.test/docs.png", auth: "oauth", state: "connected", readOnly: false };
  const notes = { ...docs, name: "notes", iconUrl: "https://old.test/notes.png" };
  fetchMcpServersMock.mockResolvedValue({ servers: [docs, notes] });
  const refresh = Promise.withResolvers<{ status: string; server: object }>();
  refreshMcpServerIconMock.mockReturnValue(refresh.promise);
  showToast("Ready", "success");
  await mount();
  refreshIconItem().click();
  route[1]("serverName", "notes");
  await tick(); await tick();
  getByRole(container, "button", { name: "More for Notes" }).click();
  expect(getByRole(container, "menuitem", { name: "Refresh icon" }).getAttribute("aria-disabled")).toBeNull();
  refresh.resolve({ status: "updated", server: { ...docs, iconUrl: "https://new.test/docs.png" } });
  await tick();
  expect(document.body.textContent).not.toContain("Icon updated");
  expect(container.querySelector(".ext-settings-logo img")?.getAttribute("src")).toBe("https://old.test/notes.png");
  route[1]("serverName", "docs");
  await tick(); await tick();
  expect(container.querySelector(".ext-settings-logo img")?.getAttribute("src")).toBe("https://old.test/docs.png");
});
