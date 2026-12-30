// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { render } from "solid-js/web";
import { Suspense, type JSX } from "solid-js";
import { MemoryRouter, Route } from "@solidjs/router";
import { createFakeGateways, createFakePopup, relayPrefix } from "./remote-gateway.fixture";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "./lib/capabilities";
import { createSettingsViewHost } from "./remote-configuration.settings-view.testing";
import { mountExtensionsPanel } from "./components/chat/ExtensionSettings.test-harness";
import { OAUTH_FLOW_TIMEOUT_MS, OAUTH_POLL_INTERVAL_MS } from "./lib/oauth-popup-flow";
import type { ExtensionCatalogEntry } from "./api/extensions";

vi.mock("./auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));
vi.mock("./components/LeftNavShell", () => ({ LeftNavShell: (props: { children?: JSX.Element }) => <div>{props.children}</div> }));

const east = relayPrefix("east");
const agent = "assistant%40east";
const PROVIDER_URL = "https://provider.example.test/authorize?state=abc";

const remoteCapabilities = {
  version: 2, extensions: { scheduler: true }, agents: ["assistant"], multiUser: true,
  enableCronMonitoring: true, user: { id: "remote-alice", name: "Alice", role: "admin" },
};

const server = (partial: Record<string, unknown> = {}) => ({
  name: "docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state: "disconnected",
  personalState: "disconnected", teamState: "disconnected", readOnly: false, ...partial,
});

let gateways: ReturnType<typeof createFakeGateways>;
let container: HTMLElement;
let dispose: (() => void) | undefined;
let settings: ReturnType<typeof createSettingsViewHost>;
let personal: "disconnected" | "connected" | "needs_reconnect";
let popup: ReturnType<typeof createFakePopup>;
let open: MockInstance<typeof window.open>;
const tick = () => vi.advanceTimersByTimeAsync(0);
const text = () => container.textContent ?? "";
const button = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim().startsWith(name));

/** Opens the settings view in the panel. */
function openSettings(kind: "extension" | "mcp", id: string, agentId = "assistant@east") {
  settings = createSettingsViewHost();
  settings.show({ kind, agentId, id });
  dispose = render(() => (
    <MemoryRouter root={(props) => <Suspense>{props.children}</Suspense>}>
      <Route path="*" component={settings.SettingsViewHost} />
    </MemoryRouter>
  ), container);
}
const radio = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((item) => item.textContent?.trim() === name);
/** Buttons of menus and dialogs, which open outside the container. */
const anywhere = (role: string, name: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>(`[role="${role}"] button, button[role="${role}"]`)).find((item) => item.textContent?.trim() === name);
const closeSettings = async () => {
  settings.close();
  await vi.waitFor(() => expect(text()).toContain("Settings closed"));
};
const type = (selector: string, value: string) => {
  const field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
async function confirmServerRemoval() {
  await vi.waitFor(() => expect(container.querySelector('[aria-label="More for Docs"]')).not.toBeNull());
  container.querySelector<HTMLButtonElement>('[aria-label="More for Docs"]')!.click();
  await vi.waitFor(() => expect(anywhere("menuitem", "Remove from East Assistant…")).toBeDefined());
  anywhere("menuitem", "Remove from East Assistant…")!.click();
  await vi.waitFor(() => expect(anywhere("alertdialog", "Remove")).toBeDefined());
  anywhere("alertdialog", "Remove")!.click();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  setCapabilitiesForTests({ extensions: {}, multiUser: false });
  personal = "disconnected";
  gateways = createFakeGateways();
  gateways.on("GET", "/api/agents", { json: [
    { id: "assistant", name: "Local Assistant" },
    { id: "assistant@east", name: "East Assistant", gateway: "east" },
    { id: "other@east", name: "Other East", gateway: "east" },
  ] });
  gateways.on("GET", `${east}/api/capabilities`, { json: remoteCapabilities });
  gateways.on("GET", new RegExp(`^${east}/api/mcp/servers\\?agent=${agent}`), () => ({ json: { canConfigureTeam: true, servers: [server({ personalState: personal, state: personal })] } }));
  gateways.on("GET", `${east}/api/mcp/oauth/status?agent=${agent}&scope=personal`, () => ({ json: { servers: [{ name: "docs", auth: "oauth", state: personal }] } }));
  gateways.on("GET", `${east}/api/mcp/oauth/status?agent=${agent}&scope=team`, { json: { servers: [{ name: "docs", auth: "oauth", state: "disconnected" }] } });
  gateways.on("POST", "/api/relay/oauth/start", { json: { authorizationUrl: PROVIDER_URL } });
  vi.stubGlobal("fetch", gateways.fetchMock);
  popup = createFakePopup();
  open = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  document.documentElement.removeAttribute("data-mage-desktop");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCapabilitiesForTests();
});

async function connectMcp() {
  openSettings("mcp", "docs");
  await vi.waitFor(() => expect(button("Connect Docs")).toBeDefined());
  button("Connect Docs")!.click();
  await tick();
}

describe("MCP sign-in of a remote agent", () => {
  it.each(["browser", "desktop"])("starts %s sign-in through the relay and confirms from fresh remote status", async (surface) => {
    if (surface === "desktop") document.documentElement.setAttribute("data-mage-desktop", "");
    await connectMcp();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const startIndex = gateways.order.findIndex((line) => line === "fetch POST /api/relay/oauth/start");
    expect(startIndex).toBeGreaterThan(-1);
    expect(gateways.requests.find((request) => request.url === "/api/relay/oauth/start")).toMatchObject({
      body: { gateway: "east", agentId: "assistant@east", scope: "personal", kind: "mcp", server: "docs" },
      headers: { "content-type": "application/json" },
    });
    if (surface === "desktop") {
      // The linked sign-in runs in the default browser: no blank window, only the provider page.
      expect(open.mock.calls).toEqual([[PROVIDER_URL, "_blank", "noopener,noreferrer"]]);
      expect(popup.location.href).toBe("");
      expect(text()).toContain("Finish sign-in in your browser…");
    } else {
      await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
      expect(text()).toContain("Finish the sign-in in the new window.");
    }
    personal = "connected";
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    expect(popup.closed).toBe(surface === "browser");
    expect(text()).not.toContain("Finish the sign-in");
    expect(text()).not.toContain("Finish sign-in");
    // The view never navigates, never sends a return path, and never leaves the relay.
    expect(gateways.localConfigurationRequests([/^\/api\/agents$/, /^\/api\/relay\/oauth\/start$/])).toEqual([]);
    expect(JSON.stringify(gateways.requests.map((request) => request.body))).not.toContain("returnTo");
  });

  it("shows a blocked window and makes no start request", async () => {
    open.mockReturnValue(null);
    await connectMcp();
    await vi.waitFor(() => expect(text()).toContain("blocked the sign-in window"));
    expect(gateways.log()).not.toContain("POST /api/relay/oauth/start");
    expect(button("Connect Docs")?.disabled).toBe(false);
  });

  it("shows a start refusal and closes the blank window", async () => {
    gateways.on("POST", "/api/relay/oauth/start", { status: 403, json: { error: "remote_oauth_denied" } });
    await connectMcp();
    await vi.waitFor(() => expect(text()).toContain("The remote gateway refused this action."));
    expect(popup.closed).toBe(true);
  });

  it("keeps waiting with no error when the window reads closed, until Cancel", async () => {
    await connectMcp();
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS * 2);
    expect(text()).toContain("Finish the sign-in in the new window.");
    expect(text()).not.toContain("closed before the connection finished");
    button("Cancel")!.click();
    await tick();
    expect(button("Connect Docs")?.disabled).toBe(false);
  });

  it("ends the wait when the gateway reports a new failed sign-in for this server", async () => {
    const url = "https://docs.example.test/mcp";
    let failedAttempts = [{ url, kind: "other", at: 1 }];
    gateways.on("GET", `${east}/api/mcp/oauth/status?agent=${agent}&scope=personal`, () => ({
      json: { servers: [{ name: "docs", url, auth: "oauth", state: "disconnected" }], failedAttempts },
    }));
    await connectMcp();
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS);
    expect(text()).toContain("Finish the sign-in in the new window.");
    failedAttempts = [{ url: `${url}/`, kind: "other", at: 2 }];
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(text()).toContain("Sign-in failed. Try again."));
    expect(button("Connect Docs")?.disabled).toBe(false);
  });

  it("times out with a visible message and closes the window", async () => {
    await connectMcp();
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    await vi.advanceTimersByTimeAsync(OAUTH_FLOW_TIMEOUT_MS + OAUTH_POLL_INTERVAL_MS * 2);
    await vi.waitFor(() => expect(text()).toContain("did not finish in time"));
    expect(popup.closed).toBe(true);
  });

  it("lets Cancel end the wait and close the window", async () => {
    await connectMcp();
    await vi.waitFor(() => expect(button("Cancel")).toBeDefined());
    button("Cancel")!.click();
    await tick();
    expect(popup.closed).toBe(true);
    expect(text()).not.toContain("Finish the sign-in");
  });

  it("ends the flow when the view moves to another agent, so a late connection finishes nothing there", async () => {
    await connectMcp();
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    gateways.on("GET", new RegExp(`^${east}/api/mcp/servers\\?agent=other%40east`), { json: { canConfigureTeam: true, servers: [server()] } });
    settings.show({ kind: "mcp", agentId: "other@east", id: "docs" });
    await tick();
    expect(popup.closed).toBe(true);
    personal = "connected";
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS * 3);
    expect(gateways.log().filter((line) => line.includes("oauth/status?agent=other%40east"))).toEqual([]);
    expect(text()).not.toContain("Finish the sign-in");
  });

  it("ignores a message from any window and decides only from remote status", async () => {
    await connectMcp();
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "mage-oauth", extension: "mcp", status: "connected" }, origin: "https://elsewhere.example.test" }));
    await tick();
    expect(button("Disconnect")).toBeUndefined();
    expect(text()).toContain("Finish the sign-in in the new window.");
  });

  it("uses the selected team scope in the start request", async () => {
    openSettings("mcp", "docs");
    await vi.waitFor(() => expect(button("Connect Docs")).toBeDefined());
    radio("Whole team")!.click();
    await tick();
    button("Connect Docs")!.click();
    await tick();
    expect(gateways.requests.find((request) => request.url === "/api/relay/oauth/start")?.body).toMatchObject({ scope: "team", kind: "mcp" });
  });

  it("disconnects, refreshes the icon, and removes only through the named gateway", async () => {
    personal = "connected";
    gateways.on("POST", new RegExp(`^${east}/api/mcp/`), { json: { ok: true, server: server(), status: "unchanged" } });
    openSettings("mcp", "docs");
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    button("Disconnect")!.click();
    await vi.waitFor(() => expect(gateways.log()).toContain(`POST ${east}/api/mcp/oauth/disconnect?agent=${agent}&server=docs&scope=personal`));
    await vi.waitFor(() => expect(button("Disconnect")?.disabled).toBe(false));
    container.querySelector<HTMLButtonElement>('[aria-label="More for Docs"]')!.click();
    await vi.waitFor(() => expect(anywhere("menuitem", "Refresh icon")).toBeDefined());
    anywhere("menuitem", "Refresh icon")!.click();
    await vi.waitFor(() => expect(gateways.log()).toContain(`POST ${east}/api/mcp/servers/icon/refresh?agent=${agent}&server=docs`));
    await vi.waitFor(() => expect(text()).toContain("No new icon found"));
    await confirmServerRemoval();
    await vi.waitFor(() => expect(gateways.log()).toContain(`POST ${east}/api/mcp/servers/remove?agent=${agent}&server=docs`));
    await vi.waitFor(() => expect(settings.shown()).toBeUndefined());
    expect(gateways.localConfigurationRequests()).toEqual([]);
  });
});

describe("core sign-in of a remote agent", () => {
  const google = (partial: Partial<ExtensionCatalogEntry> = {}): ExtensionCatalogEntry => ({
    id: "google", displayName: "Google", description: "Drive", builtIn: false, enabled: true, configured: true, missingConfig: [],
    configurable: true, managedAtRoot: false, configJsonSchema: null, requiredSecrets: [], advancedConfigFields: [], configValues: {},
    configRoutePath: null, oauth: { provider: "google", scopes: ["drive"] }, tier: "toggle-only", ...partial,
  });
  let team: { state: string; connected: boolean; provider: string; scopes?: string[]; connectedAt?: number; canConfigureTeam: boolean };

  beforeEach(() => {
    team = { state: "disconnected", connected: false, provider: "google", canConfigureTeam: true };
    gateways.on("GET", `${east}/api/agents/${agent}/extensions`, { json: { extensions: [google()] } });
    gateways.on("GET", `${east}/api/oauth/google/status?agent=${agent}&scope=team`, () => ({ json: team }));
    gateways.on("GET", `${east}/api/oauth/google/status?agent=${agent}&scope=personal`, { json: { state: "disconnected", connected: false, provider: "google", canConfigureTeam: true } });
  });

  async function connectGoogle() {
    openSettings("extension", "google");
    await vi.waitFor(() => expect(button("Connect Google")).toBeDefined());
    radio("Whole team")!.click();
    await tick();
    button("Connect Google")!.click();
    await tick();
  }

  it("starts a core grant with explicit scope and the required provider scopes, then confirms the new connection", async () => {
    await connectGoogle();
    expect(gateways.requests.find((request) => request.url === "/api/relay/oauth/start")?.body).toEqual({
      gateway: "east", agentId: "assistant@east", scope: "team", kind: "core", provider: "google", scopes: ["drive"],
    });
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    team = { ...team, state: "connected", connected: true, scopes: ["drive"], connectedAt: 10 };
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    expect(popup.closed).toBe(true);
  });

  it("shows a denied grant when the provider did not give the required access", async () => {
    await connectGoogle();
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    team = { ...team, state: "connected", connected: true, scopes: [], connectedAt: 10 };
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(text()).toContain("did not grant the required access"));
    expect(popup.closed).toBe(true);
  });

  it("does not take an old connection for a new grant when the connection time stays the same", async () => {
    team = { ...team, state: "needs_reconnect", connected: false };
    openSettings("extension", "google");
    await vi.waitFor(() => expect(button("Connect Google") ?? button("Reconnect")).toBeDefined());
    radio("Whole team")!.click();
    await tick();
    button("Reconnect")!.click();
    await tick();
    await vi.waitFor(() => expect(popup.location.href).toBe(PROVIDER_URL));
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_INTERVAL_MS);
    expect(text()).not.toContain("closed before the connection finished");
    expect(text()).not.toContain("Connected");
    button("Cancel")!.click();
    await tick();
    expect(button("Reconnect")?.disabled).toBe(false);
  });

  it("starts no status refresh after the settings close during a core disconnect", async () => {
    team = { ...team, state: "connected", connected: true, scopes: ["drive"], connectedAt: 10 };
    let finish: (() => void) | undefined;
    gateways.on("POST", `${east}/api/oauth/google/disconnect?agent=${agent}&scope=team`, () => new Promise((resolve) => { finish = () => resolve({ json: { state: "disconnected", connected: false, provider: "google" } }); }));
    openSettings("extension", "google");
    await vi.waitFor(() => expect(button("Connect Google") ?? button("Disconnect")).toBeDefined());
    radio("Whole team")!.click();
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    button("Disconnect")!.click();
    await vi.waitFor(() => expect(finish).toBeDefined());
    await closeSettings();
    const before = gateways.requests.length;
    finish!();
    await tick();
    await tick();
    expect(gateways.requests.length).toBe(before);
  });

  it("chooses Just me after the capabilities arrive, even when the team status was ready first", async () => {
    let answerCapabilities!: () => void;
    gateways.on("GET", `${east}/api/capabilities`, () => new Promise((resolve) => { answerCapabilities = () => resolve({ json: remoteCapabilities }); }));
    team = { ...team, state: "connected", connected: true, scopes: ["drive"], connectedAt: 10 };
    gateways.on("GET", `${east}/api/oauth/google/status?agent=${agent}&scope=personal`, { json: { state: "connected", connected: true, provider: "google", scopes: ["drive"], connectedAt: 20, canConfigureTeam: true } });
    gateways.on("POST", `${east}/api/oauth/google/disconnect?agent=${agent}&scope=personal`, { json: { state: "disconnected", connected: false, provider: "google" } });
    openSettings("extension", "google");
    await vi.waitFor(() => expect(answerCapabilities).toBeDefined());
    await tick();
    // No scope is read or chosen before the requester is known.
    expect(gateways.log().filter((line) => line.includes("/oauth/google/status"))).toEqual([]);
    answerCapabilities();
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    expect(radio("Just me")?.getAttribute("aria-checked")).toBe("true");
    button("Disconnect")!.click();
    await vi.waitFor(() => expect(gateways.log()).toContain(`POST ${east}/api/oauth/google/disconnect?agent=${agent}&scope=personal`));
  });

  it("shows a failed capabilities read with a Retry instead of choosing a scope, and recovers without navigation", async () => {
    let capabilities: { status: number; json: unknown } = { status: 500, json: {} };
    gateways.on("GET", `${east}/api/capabilities`, () => capabilities);
    openSettings("extension", "google");
    await vi.waitFor(() => expect(text()).toContain("Could not read who you are on east."));
    expect(gateways.log().filter((line) => line.includes("/oauth/google/status"))).toEqual([]);
    capabilities = { status: 200, json: remoteCapabilities };
    button("Retry")!.click();
    await vi.waitFor(() => expect(button("Connect Google")).toBeDefined());
    await vi.waitFor(() => expect(text()).not.toContain("Could not read who you are"));
    expect(gateways.localConfigurationRequests()).toEqual([]);
  });

  it("names a remote status refusal instead of showing a disconnected grant", async () => {
    gateways.on("GET", `${east}/api/oauth/google/status?agent=${agent}&scope=team`, { status: 403, json: { error: "forbidden" } });
    openSettings("extension", "google");
    await vi.waitFor(() => expect(text()).toContain("OAuth status failed (403)"));
  });
});

describe("MCP configuration of a remote agent", () => {
  it("edits the label and the server config of a remote agent through the relay", async () => {
    gateways.on("GET", new RegExp(`^${east}/api/mcp/servers\\?agent=${agent}`), { json: { canConfigureTeam: true, canEditLabels: true, servers: [server({ auth: "none", state: "connected" })] } });
    gateways.on("GET", `${east}/api/mcp/servers/config?agent=${agent}&server=docs`, { json: { name: "docs", type: "http", editable: true, config: { url: "https://docs.test/mcp" } } });
    gateways.on("POST", `${east}/api/mcp/servers/config?agent=${agent}&server=docs`, (request) => ({ json: { name: "docs", type: "http", editable: true, config: (request.body as { config: unknown }).config } }));
    gateways.on("POST", `${east}/api/mcp/servers/label?agent=${agent}&server=docs`, { json: { ok: true } });
    openSettings("mcp", "docs");
    await vi.waitFor(() => expect(container.querySelector("textarea")?.value).toContain("https://docs.test/mcp"));
    type("textarea", JSON.stringify({ url: "https://docs.test/v2" }));
    await vi.waitFor(() => expect(button("Save")?.disabled).toBe(false));
    button("Save")!.click();
    await vi.waitFor(() => expect(gateways.requests.find((request) => request.url === `${east}/api/mcp/servers/config?agent=${agent}&server=docs` && request.method === "POST")?.body).toEqual({ config: { url: "https://docs.test/v2" } }));
    await vi.waitFor(() => expect(text()).toContain("Saved"));
    button("Name and description")!.click();
    type('input[maxlength="100"]', "Manuals");
    await vi.waitFor(() => expect(button("Save")?.disabled).toBe(false));
    button("Save")!.click();
    await vi.waitFor(() => expect(gateways.log()).toContain(`POST ${east}/api/mcp/servers/label?agent=${agent}&server=docs`));
    expect(gateways.localConfigurationRequests()).toEqual([]);
  });

  it("enables a shared catalog server for the remote agent through the relay", async () => {
    gateways.on("GET", new RegExp(`^${east}/api/mcp/servers\\?agent=${agent}`), { json: { canConfigureTeam: true, servers: [server({ shared: true, enabled: false })] } });
    gateways.on("POST", `${east}/api/mcp/servers/shared?agent=${agent}&server=docs`, (request) => ({ json: { server: server({ shared: true, enabled: (request.body as { enabled: boolean }).enabled }) } }));
    gateways.on("GET", `${east}/api/agents/${agent}/extensions`, { json: { extensions: [] } });
    gateways.on("GET", `${east}/api/agents/${agent}/connections`, { json: { connections: [] } });
    gateways.on("GET", new RegExp(`^${east}/api/.*top-extensions`), { json: { extensions: [], mcp: [], system: { extensions: [], mcp: [] } } });
    dispose = mountExtensionsPanel(container, {
      gateway: "east", ready: true, unknown: false, multiUser: false, localClis: false, enableCronMonitoring: false,
      retry: () => undefined, isStaff: false, isSuperadmin: false, isExtensionEnabled: (id) => id === "mcp",
    }, "assistant@east");
    await vi.waitFor(() => expect(button("Add")).toBeDefined());
    container.querySelector<HTMLButtonElement>('button[aria-label="Add Docs"]')!.click();
    await vi.waitFor(() => expect(gateways.requests.find((request) => request.url.includes("/mcp/servers/shared"))?.body).toEqual({ enabled: true }));
    expect(gateways.localConfigurationRequests()).toEqual([]);
  });
});

describe("late answers of MCP controls", () => {
  const other = "other%40east";
  beforeEach(() => {
    gateways.on("GET", new RegExp(`^${east}/api/mcp/servers\\?agent=${other}`), { json: { canConfigureTeam: true, servers: [server({ personalState: "connected", state: "connected" })] } });
    gateways.on("GET", `${east}/api/mcp/oauth/status?agent=${other}&scope=personal`, { json: { servers: [{ name: "docs", auth: "oauth", state: "connected" }] } });
    gateways.on("GET", `${east}/api/mcp/oauth/status?agent=${other}&scope=team`, { json: { servers: [{ name: "docs", auth: "oauth", state: "disconnected" }] } });
  });

  it("does not act on a late remove after the MCP settings close, and starts no refresh or error", async () => {
    personal = "connected";
    let finish: (() => void) | undefined;
    gateways.on("POST", `${east}/api/mcp/servers/remove?agent=${agent}&server=docs`, () => new Promise((resolve) => { finish = () => resolve({ json: { ok: true } }); }));
    openSettings("mcp", "docs");
    await confirmServerRemoval();
    await vi.waitFor(() => expect(finish).toBeDefined());
    await closeSettings();
    const before = gateways.requests.length;
    finish!();
    await tick();
    await tick();
    expect(settings.shown()).toBeUndefined();
    expect(gateways.requests.length).toBe(before);
  });

  it("starts no list refresh after the settings close during a disconnect", async () => {
    personal = "connected";
    let finish: (() => void) | undefined;
    gateways.on("POST", `${east}/api/mcp/oauth/disconnect?agent=${agent}&server=docs&scope=personal`, () => new Promise((resolve) => { finish = () => resolve({ json: { ok: true } }); }));
    openSettings("mcp", "docs");
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    button("Disconnect")!.click();
    await vi.waitFor(() => expect(finish).toBeDefined());
    await closeSettings();
    const before = gateways.requests.length;
    finish!();
    await tick();
    await tick();
    expect(gateways.requests.length).toBe(before);
  });

  it("does not close the settings of the new agent when its remove ends late", async () => {
    personal = "connected";
    let finish: (() => void) | undefined;
    gateways.on("POST", `${east}/api/mcp/servers/remove?agent=${agent}&server=docs`, () => new Promise((resolve) => { finish = () => resolve({ json: { ok: true } }); }));
    openSettings("mcp", "docs");
    await confirmServerRemoval();
    await vi.waitFor(() => expect(finish).toBeDefined());
    settings.show({ kind: "mcp", agentId: "other@east", id: "docs" });
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    finish!();
    await tick();
    await tick();
    expect(settings.shown()).toEqual({ kind: "mcp", agentId: "other@east", id: "docs" });
    expect(button("Disconnect")?.disabled).toBe(false);
  });

  it("ignores a late disconnect error of the old agent and keeps the new view usable", async () => {
    personal = "connected";
    let fail: (() => void) | undefined;
    gateways.on("POST", `${east}/api/mcp/oauth/disconnect?agent=${agent}&server=docs&scope=personal`, () => new Promise((resolve) => { fail = () => resolve({ status: 403, json: { error: "forbidden" } }); }));
    openSettings("mcp", "docs");
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    button("Disconnect")!.click();
    await vi.waitFor(() => expect(fail).toBeDefined());
    settings.show({ kind: "mcp", agentId: "other@east", id: "docs" });
    await vi.waitFor(() => expect(button("Disconnect")).toBeDefined());
    fail!();
    await tick();
    await tick();
    expect(text()).not.toContain("Failed to disconnect MCP server.");
    expect(button("Disconnect")?.disabled).toBe(false);
  });

  it("does not carry an unsaved config draft to the next agent, and sends no old draft", async () => {
    gateways.on("GET", new RegExp(`^${east}/api/mcp/servers\\?agent=(${agent}|${other})`), { json: { canConfigureTeam: true, servers: [server({ auth: "none", state: "connected" })] } });
    gateways.on("GET", `${east}/api/mcp/servers/config?agent=${agent}&server=docs`, { json: { name: "docs", type: "http", editable: true, config: { url: "https://east.test/mcp" } } });
    gateways.on("GET", `${east}/api/mcp/servers/config?agent=${other}&server=docs`, { json: { name: "docs", type: "http", editable: true, config: { url: "https://other.test/mcp" } } });
    gateways.on("POST", `${east}/api/mcp/servers/config?agent=${other}&server=docs`, { json: { name: "docs", type: "http", editable: true, config: {} } });
    openSettings("mcp", "docs");
    await vi.waitFor(() => expect(container.querySelector("textarea")?.value).toContain("east.test"));
    const editor = container.querySelector("textarea")!;
    editor.value = JSON.stringify({ url: "https://draft.test/mcp" });
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    settings.show({ kind: "mcp", agentId: "other@east", id: "docs" });
    await vi.waitFor(() => expect(container.querySelector("textarea")?.value).toContain("other.test"));
    expect(button("Save")?.disabled ?? true).toBe(true);
    type("textarea", JSON.stringify({ url: "https://other.test/v2" }));
    await vi.waitFor(() => expect(button("Save")?.disabled).toBe(false));
    button("Save")!.click();
    await vi.waitFor(() => expect(gateways.requests.some((request) => request.method === "POST" && request.url.includes("/mcp/servers/config"))).toBe(true));
    expect(JSON.stringify(gateways.requests.filter((request) => request.method === "POST").map((request) => request.body))).not.toContain("draft.test");
  });
});
