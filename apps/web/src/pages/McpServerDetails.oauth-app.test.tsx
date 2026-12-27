// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";

const { fetchMcpServersMock, fetchMcpServerConfigMock, saveMcpServerConfigMock } = vi.hoisted(() => ({
  fetchMcpServersMock: vi.fn(),
  fetchMcpServerConfigMock: vi.fn(),
  saveMcpServerConfigMock: vi.fn(),
}));

vi.mock("../api/mcp-servers", async () => ({
  iconRefreshOutcome: vi.fn(),
  refreshMcpServerIcon: vi.fn(),
  cachedMcpServers: () => undefined,
  mcpDisplayName: (name: string, title?: string) => title || name.charAt(0).toUpperCase() + name.slice(1),
  fetchMcpServersFast: fetchMcpServersMock,
  fetchMcpServer: fetchMcpServersMock,
  fetchMcpServerConfig: fetchMcpServerConfigMock,
  saveMcpServerConfig: saveMcpServerConfigMock,
  removeMcpServer: vi.fn(),
  saveMcpServerLabel: vi.fn(),
  setSharedMcpServer: vi.fn(),
  disconnectMcpServer: vi.fn(),
}));
vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: { user: { id: "u" } } }) }));
import { McpServerDetails } from "./McpServerDetails";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { useRequester } from "../lib/requester";
import { createExtensionsView } from "../components/chat/extensions-view";

const REDIRECT = "https://gw.test/api/mcp/oauth/callback";
const MASK = "••••••••";
let container: HTMLElement;
let dispose: () => void;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim() === label)!;
const toggle = () => button("OAuth app");
const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
const clientInput = () => container.querySelector<HTMLInputElement>('input[type="text"]:not([readonly])')!;
const secretInput = () => container.querySelector<HTMLInputElement>('input[type="password"]')!;

const list = (overrides: Record<string, unknown> = {}, canConfigureTeam: boolean | null = true) => ({
  ...(canConfigureTeam === null ? {} : { canConfigureTeam }),
  servers: [{ name: "slack", type: "http", url: "https://slack.test/mcp", auth: "oauth", state: "disconnected", teamState: "disconnected", readOnly: false, ...overrides }],
});
const configView = (oauth: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) => ({
  name: "slack", type: "http", editable: true, oauthRedirectUri: REDIRECT,
  config: { url: "https://slack.test/mcp", mageManaged: true, ...(oauth ? { oauth } : {}) }, ...extra,
});

/** The settings view, with the properties that the Extensions panel gives it. */
function SettingsView() {
  const requester = useRequester(() => undefined);
  return <McpServerDetails panel={{ id: "scribe", name: "slack", gateway: undefined, agentName: "Scribe", requester,
    view: createExtensionsView(), toggle: () => undefined, onChanged: () => {} }} />;
}

async function mount() {
  dispose = render(() => <SettingsView />, container);
  await tick(); await tick(); await tick();
}

beforeEach(() => {
  vi.resetAllMocks();
  setCapabilitiesForTests({ multiUser: false });
  fetchMcpServersMock.mockResolvedValue(list());
  fetchMcpServerConfigMock.mockResolvedValue(configView({ clientId: "cid-1", clientSecret: MASK, scopes: ["chat:write"] }));
  container = document.createElement("div");
  document.body.appendChild(container);
});
afterEach(() => { dispose?.(); container.remove(); resetCapabilitiesForTests(); });

describe("OAuth app section", () => {
  it("does not say that changes apply to everyone on a single-user gateway", async () => {
    await mount();
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).not.toContain("Changes apply to everyone");
  });

  it("is a collapsed disclosure button below the connection card", async () => {
    setCapabilitiesForTests({ multiUser: true });
    await mount();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    const panel = container.querySelector<HTMLElement>(`#${toggle().getAttribute("aria-controls")}`)!;
    expect(panel.hidden).toBe(true);
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("Changes apply to everyone on this agent.");
    expect(panel.querySelector<HTMLInputElement>("input[readonly]")!.value).toBe(REDIRECT);
    expect(clientInput().value).toBe("cid-1");
    expect(secretInput().value).toBe(MASK);
    expect(container.textContent).not.toContain("shh");
  });

  it.each([
    ["a plain member", () => fetchMcpServersMock.mockResolvedValue(list({}, false))],
    ["permissions that did not load", () => fetchMcpServersMock.mockResolvedValue(list({}, null))],
    ["a shared server", () => fetchMcpServersMock.mockResolvedValue(list({ shared: true, enabled: true }))],
    ["a DCR server without a saved client ID", () => fetchMcpServerConfigMock.mockResolvedValue(configView(undefined))],
    ["an older extension without the redirect URL", () => fetchMcpServerConfigMock.mockResolvedValue(configView({ clientId: "cid-1" }, { oauthRedirectUri: undefined }))],
    ["a server list still loading", () => fetchMcpServersMock.mockReturnValue(new Promise(() => {}))],
    ["a failed server list read", () => fetchMcpServersMock.mockRejectedValue(new Error("boom"))],
    ["a failed config read", () => fetchMcpServerConfigMock.mockRejectedValue(new Error("boom"))],
  ])("is hidden for %s", async (_name, arrange) => {
    arrange();
    await mount();
    expect(container.textContent).not.toContain("OAuth app");
  });

  it("enables Save and Discard only on a change, and warns about a new client ID", async () => {
    setCapabilitiesForTests({ multiUser: true });
    await mount();
    toggle().click();
    expect(button("Save").disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
    type(clientInput(), "cid-2");
    expect(button("Save").disabled).toBe(false);
    expect(container.textContent).toContain("A new client ID signs everyone out of Slack on this agent. Each person reconnects once.");
    type(clientInput(), "  ");
    expect(button("Save").disabled).toBe(true);
    button("Discard").click();
    expect(clientInput().value).toBe("cid-1");
    expect(container.textContent).not.toContain("A new client ID signs everyone out");
  });

  it("keeps unsaved edits through collapse and reopen", async () => {
    await mount();
    toggle().click();
    type(clientInput(), "cid-2");
    type(secretInput(), "new-secret");
    toggle().click();
    toggle().click();
    expect(clientInput().value).toBe("cid-2");
    expect(secretInput().value).toBe("new-secret");
  });

  it("keeps the mask and trims a changed client ID", async () => {
    await mount();
    toggle().click();
    type(clientInput(), " cid-2 ");
    saveMcpServerConfigMock.mockResolvedValue(configView({ clientId: "x" }));
    button("Save").click();
    await tick();
    expect(saveMcpServerConfigMock).toHaveBeenCalledWith("scribe", "slack", { url: "https://slack.test/mcp", mageManaged: true, oauth: { clientId: "cid-2", clientSecret: MASK, scopes: ["chat:write"] } }, undefined);
    await vi.waitFor(() => expect(container.textContent).toContain("Saved"));
    expect(fetchMcpServerConfigMock.mock.calls.length).toBeGreaterThan(1);
  });

  it("adds a secret when none is saved", async () => {
    fetchMcpServerConfigMock.mockResolvedValue(configView({ clientId: "cid-1" }));
    await mount();
    toggle().click();
    expect(secretInput().value).toBe("");
    type(secretInput(), "s3cret-new");
    saveMcpServerConfigMock.mockResolvedValue(configView({ clientId: "cid-1" }));
    button("Save").click();
    await tick();
    expect(saveMcpServerConfigMock.mock.calls[0]?.[2]).toMatchObject({ oauth: { clientId: "cid-1", clientSecret: "s3cret-new" } });
  });
});
