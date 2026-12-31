// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { A, Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import { ChatView } from "./ChatView";
import { SETTINGS_REDIRECT_PATHS, SettingsRedirect } from "../pages/SettingsRedirect";
import { ToolbarOnlyShell } from "./ChatView.test-shell";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { saveDurableMode } from "../api/durable-mode";

vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));
import { PageNavigationContext } from "../api/core";

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
let releaseDurableResponse: ((response: Response) => void) | undefined;
let options: {
  agentId?: string;
  durable?: boolean;
  scheduler?: boolean;
  webhooks?: boolean;
  durableMode?: boolean | "hold" | "fail";
  capabilities?: Parameters<typeof setCapabilitiesForTests>[0];
  extraFetch?: (path: string) => Response | Promise<Response> | undefined;
};

function installFetch() {
  const opts = options;
  const agentId = opts.agentId ?? "sage";
  const durableAgent = opts.durable === true;
  const agent = { id: agentId, name: "Sage", model: { provider: "openai", model: "gpt-4o-mini" }, ...(durableAgent ? { durable: true } : {}), ...(agentId.includes("@") ? { gateway: "ams" } : {}) };
  releaseDurableResponse = undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    const extra = opts.extraFetch?.(path);
    if (extra) return extra;
    if (path === `/api/agents/${encodeURIComponent(agentId)}/settings`) return Response.json({ name: "Sage", canEditAgent: true, skills: { global: [], agent: [], user: [] } });
    if (path.endsWith("/agent-management/models")) return Response.json({ models: [] });
    if (path === "/api/agents/sage" || path === "/api/agents/pom%40ams") return Response.json(agent);
    if (path.endsWith("/suggestions")) return Response.json([]);
    if (path.startsWith("/api/agents/sessions")) return Response.json({ items: [] });
    if (path === "/api/agents/status") return Response.json({ statuses: { [agentId]: "idle" } });
    if (path.includes("/history?")) return Response.json({ messages: [], isStreaming: false, activeTurn: null });
    if (path.includes("/history")) return Response.json({ messages: [], isStreaming: false, activeTurn: null });
    if (path === "/api/me/durable-mode") {
      if (opts.durableMode === "hold") return new Promise<Response>((resolve) => { releaseDurableResponse = resolve; });
      if (opts.durableMode === "fail") return Response.json({ error: "nope" }, { status: 500 });
      return Response.json({ enabled: opts.durableMode === true });
    }
    if (path.endsWith("/extensions")) return Response.json({ extensions: [] });
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.includes("/api/schedules")) return Response.json([]);
    if (path.endsWith("/webhooks")) return Response.json([]);
    if (path.endsWith("/dashboards")) return Response.json([]);
    if (path.endsWith("/threads")) return Response.json([]);
    if (path.includes("/feed?")) return Response.json({ items: [], hasBefore: false, hasAfter: false, live: null });
    if (path.endsWith("/memory")) return Response.json({ topics: [], plan: { goals: [], nextSteps: [], updatedAt: null }, gauge: { inputTokens: 0, ceilingTokens: null } });
    if (path.endsWith("/artifacts") || path.includes("/artifacts?")) return Response.json({ items: [], total: 0, agentTotal: 0, nextCursor: null });
    if (path.includes("/api/relay/")) return Response.json({});
    return Response.json({});
  }));
}

function mount(path: string, withLink?: { href: string; label: string }) {
  options.agentId = options.agentId ?? "sage";
  installFetch();
  history.replaceState({}, "", path);
  dispose = render(() => <PageNavigationContext.Provider value={() => false}>
    <Router>
      <Route path={SETTINGS_REDIRECT_PATHS} component={SettingsRedirect} />
      <Route path="/chat/:agentId/:view?" component={() => <>
        <ToolbarOnlyShell><ChatView /></ToolbarOnlyShell>
        {withLink ? <A href={withLink.href}>{withLink.label}</A> : null}
      </>} />
    </Router>
  </PageNavigationContext.Provider>, container);
}

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readonly readyState = 0;
    close() {}
  });
  const previous = fetch;
  vi.stubGlobal("fetch", async () => Response.json({ enabled: false }));
  await saveDurableMode(false);
  vi.stubGlobal("fetch", previous);
  options = {};
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

const panelOf = (name: string) => queryByRole(container, "region", { name });
const waitPanel = (name: string) => waitFor(() => expect(panelOf(name)).toBeTruthy());

describe("?panel= on a chat route", () => {
  it.each<[string, { scheduler?: boolean; webhooks?: boolean }, string]>([
    ["settings", {}, "Settings"],
    ["extensions", {}, "Extensions"],
    ["jobs", { scheduler: true }, "Jobs"],
    ["webhooks", { webhooks: true }, "Webhooks"],
  ])("opens %s when its panel exists and drops the query", async (panel, extra, label) => {
    options = { ...extra, capabilities: { multiUser: false, extensions: { scheduler: extra.scheduler === true, webhooks: extra.webhooks === true } } };
    setCapabilitiesForTests(options.capabilities!);
    mount(`/chat/sage?panel=${panel}`);
    await waitPanel(label);
    expect(getByRole(container, "button", { name: new RegExp(`^${label}`) }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(location.search).toBe(""));
  });

  it.each([
    ["artifacts", "Artifacts"],
    ["memory", "Memory"],
  ] as const)("opens %s in the durable main chat", async (panel, label) => {
    setCapabilitiesForTests({ multiUser: true, user: { id: `panel-${panel}` } });
    options = { durable: true, durableMode: true };
    mount(`/chat/sage?panel=${panel}`);
    await waitPanel(label);
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("opens Device access for a linked agent and nothing for a local one", async () => {
    setCapabilitiesForTests({ multiUser: false });
    options = { agentId: "pom@ams" };
    mount("/chat/pom%40ams?panel=device");
    await waitPanel("Access to this Mac");
    await waitFor(() => expect(location.search).toBe(""));
    dispose?.();
    container.innerHTML = "";
    options = {};
    mount("/chat/sage?panel=device");
    await waitFor(() => expect(location.search).toBe(""));
    expect(container.querySelector(".panel-surface")).toBeNull();
  });

  it("opens Webhooks for a linked agent", async () => {
    const capabilities = { multiUser: false, extensions: { webhooks: true } };
    setCapabilitiesForTests(capabilities);
    options = { agentId: "pom@ams", extraFetch: (path) => {
      if (path === "/api/agents") return Response.json([{ id: "pom@ams", name: "Sage", gateway: "ams" }]);
      if (path.endsWith("/api/capabilities")) return Response.json(capabilities);
      return undefined;
    } };
    mount("/chat/pom%40ams?panel=webhooks");
    await waitPanel("Webhooks");
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("opens the Connections side with tab=connections and ignores other tabs", async () => {
    setCapabilitiesForTests({ multiUser: false });
    options = {};
    mount("/chat/sage?panel=extensions&tab=connections");
    await waitPanel("Extensions");
    const region = getByRole(container, "region", { name: "Extensions" });
    expect(getByRole(region, "tab", { name: "Connections" }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(location.search).toBe(""));
    dispose?.();
    container.innerHTML = "";
    mount("/chat/sage?panel=extensions&tab=other");
    await waitPanel("Extensions");
    const second = getByRole(container, "region", { name: "Extensions" });
    expect(getByRole(second, "tab", { name: "Extensions" }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("opens the Dashboards side with tab=dashboards and Files for other tabs", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "panel-artifacts-tab" } });
    options = { durable: true, durableMode: true };
    mount("/chat/sage?panel=artifacts&tab=dashboards");
    await waitPanel("Artifacts");
    const region = getByRole(container, "region", { name: "Artifacts" });
    expect(getByRole(region, "tab", { name: "Dashboards" }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(location.search).toBe(""));
    dispose?.();
    container.innerHTML = "";
    setCapabilitiesForTests({ multiUser: true, user: { id: "panel-artifacts-tab-two" } });
    mount("/chat/sage?panel=artifacts&tab=other");
    await waitPanel("Artifacts");
    const second = getByRole(container, "region", { name: "Artifacts" });
    expect(getByRole(second, "tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
  });

  it.each([
    ["unknown", {}, "bogus"],
    ["absent jobs", {}, "jobs"],
    ["absent artifacts", {}, "artifacts"],
  ] as const)("opens no panel without an error for %s", async (_name, extra, panel) => {
    setCapabilitiesForTests({ multiUser: false });
    options = extra;
    mount(`/chat/sage?panel=${panel}`);
    await waitFor(() => expect(location.search).toBe(""));
    expect(container.querySelector(".panel-surface")).toBeNull();
    expect(queryByRole(container, "alert")).toBeNull();
  });

  it("keeps other query parameters when it drops panel and tab", async () => {
    setCapabilitiesForTests({ multiUser: false });
    options = {};
    mount("/chat/sage?keep=value&panel=settings");
    await waitPanel("Settings");
    await waitFor(() => expect(location.search).toBe("?keep=value"));
  });

  it("opens a panel when the query changes on a chat that is already open", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { scheduler: true } });
    options = { scheduler: true };
    mount("/chat/sage", { href: "/chat/sage?panel=jobs", label: "Open jobs" });
    await waitFor(() => expect(getByRole(container, "button", { name: /^Jobs/ })).toBeTruthy());
    expect(queryByRole(container, "region", { name: "Jobs" })).toBeNull();
    getByRole(container, "link", { name: "Open jobs" }).click();
    await waitPanel("Jobs");
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("lets ?dashboard= win and drops panel and tab", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "panel-dashboard-wins" } });
    options = { durable: true, durableMode: true };
    mount("/chat/sage?dashboard=garden&panel=memory&tab=dashboards");
    await waitFor(() => expect(location.search).toBe(""));
    expect(document.querySelector("iframe[title='Dashboard dashboard']")).toBeTruthy();
    expect(queryByRole(container, "region", { name: "Memory" })).toBeNull();
  });

  it("reads the room and team run loops of the agent with the Memory panel, not with the chat", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "panel-loops" } });
    const reads: string[] = [];
    const items = [{ id: "m_room", type: "loop", status: "quiet", agent: { id: "sage", name: "Sage" },
      place: { kind: "memory", opens: "room" }, text: "Order rope", href: "/rooms/harbor" }];
    options = { durable: true, durableMode: true, extraFetch: (path) => path === "/api/me/open-loops"
      ? (reads.push(path), Response.json({ items, questionCheck: true })) : undefined };
    mount("/chat/sage", { href: "/chat/sage?panel=memory", label: "Show memory" });
    await waitFor(() => expect(getByRole(container, "button", { name: /^Extensions/ })).toBeTruthy());
    expect(reads).toEqual([]);
    fireEvent.click(getByRole(container, "link", { name: "Show memory" }));
    await waitFor(() => expect(getByRole(container, "button", { name: "Mark done: Order rope" })).toBeTruthy());
    expect(reads.length).toBeGreaterThan(0);
  });

  it("waits for a delayed durable-mode answer before opening Artifacts", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "panel-delayed" } });
    options = { durable: true, durableMode: "hold" };
    mount("/chat/sage?panel=artifacts");
    await waitFor(() => expect(getByRole(container, "button", { name: /^Extensions/ })).toBeTruthy());
    await waitFor(() => expect(releaseDurableResponse).toBeTypeOf("function"));
    expect(queryByRole(container, "region", { name: "Artifacts" })).toBeNull();
    expect(location.search).toContain("panel=artifacts");
    releaseDurableResponse!(Response.json({ enabled: true }));
    await waitPanel("Artifacts");
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("treats a failed durable-mode read as off, opening no panel and no error", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "panel-failed" } });
    options = { durable: true, durableMode: "fail" };
    mount("/chat/sage?panel=artifacts");
    await waitFor(() => expect(location.search).toBe(""));
    expect(queryByRole(container, "region", { name: "Artifacts" })).toBeNull();
    expect(queryByRole(container, "alert")).toBeNull();
  });

  it("opens a phone panel the way the phone panel tabs do", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { scheduler: true } });
    options = { scheduler: true };
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 768px)", addEventListener() {}, removeEventListener() {},
    }));
    mount("/chat/sage?panel=jobs");
    await waitPanel("Jobs");
    const tabs = getByRole(container, "tablist", { name: "Agent tools" });
    expect(getByRole(tabs, "tab", { name: "Jobs" }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(location.search).toBe(""));
  });
});

describe("?ext= on a chat route", () => {
  const exa = { id: "exa", displayName: "Exa", description: "Search the web", enabled: true, configured: true, tier: "auto-form",
    configValues: {}, configJsonSchema: { type: "object", properties: { region: { type: "string", title: "Region" } } } };
  const linear = { id: "linear", displayName: "Linear", description: "Issues", enabled: true, configured: true, tier: "toggle-only",
    configValues: {}, oauth: { provider: "linear", scopes: ["read"] }, oauthConnected: true };
  const withExtensions = (path: string) => {
    if (/\/agents\/sage\/extensions$/.test(path)) return Response.json({ extensions: [exa, linear] });
    if (path.includes("/api/oauth/linear/status")) return Response.json({ connected: true, state: "connected", account: "lea@example.test", scopes: ["read"] });
    return undefined;
  };
  const heading = (name: string) => queryByRole(container, "heading", { name });
  const back = () => container.querySelector<HTMLButtonElement>(".panel-surface-header .panel-surface-back")!;

  it("opens the settings, keeps the address, and Back removes it while the draft stays", async () => {
    setCapabilitiesForTests({ multiUser: false });
    options = { extraFetch: withExtensions };
    mount("/chat/sage?keep=value&panel=extensions&ext=exa");
    await waitFor(() => expect(heading("Exa")).toBeTruthy());
    const composer = () => container.querySelector("textarea")!;
    await waitFor(() => expect(composer()).toBeTruthy());
    fireEvent.input(composer(), { target: { value: "half a thought" } });
    expect(location.search).toBe("?keep=value&panel=extensions&ext=exa");
    back().click();
    await waitFor(() => expect(location.search).toBe("?keep=value"));
    expect(heading("Exa")).toBeNull();
    expect(composer().value).toBe("half a thought");
    getByRole(container, "button", { name: "Configure Exa" }).click();
    await waitFor(() => expect(location.search).toBe("?keep=value&panel=extensions&ext=exa"));
    getByRole(container, "button", { name: "Close panel" }).click();
    await waitFor(() => expect(location.search).toBe("?keep=value"));
  });

  it("shows the result of a sign-in once", async () => {
    setCapabilitiesForTests({ multiUser: false });
    options = { extraFetch: withExtensions };
    mount("/chat/sage?panel=extensions&ext=linear&oauth=error&oauth_scope=team&oauth_error=Access%20refused");
    await waitFor(() => expect(container.textContent).toContain("Access refused"));
    await waitFor(() => expect(location.search).toBe("?panel=extensions&ext=linear"));
    back().click();
    await waitFor(() => expect(location.search).toBe(""));
    getByRole(container, "button", { name: "Configure Linear" }).click();
    await waitFor(() => expect(heading("Linear")).toBeTruthy());
    await waitFor(() => expect(container.textContent).toContain("lea@example.test"));
    expect(container.textContent).not.toContain("Access refused");
  });

  it("shows a new sign-in result for the settings that are already open", async () => {
    setCapabilitiesForTests({ multiUser: false });
    options = { extraFetch: withExtensions };
    mount("/chat/sage?panel=extensions&ext=linear", { href: "/chat/sage?panel=extensions&ext=linear&oauth=error&oauth_error=Access%20refused", label: "Sign-in link" });
    await waitFor(() => expect(container.textContent).toContain("lea@example.test"));
    getByRole(container, "link", { name: "Sign-in link" }).click();
    await waitFor(() => expect(container.textContent).toContain("Access refused"));
    await waitFor(() => expect(location.search).toBe("?panel=extensions&ext=linear"));
  });

  it("opens the Webhooks panel for ext=webhooks, and says when the agent does not have it", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { webhooks: true } });
    options = { webhooks: true, extraFetch: withExtensions };
    mount("/chat/sage?panel=extensions&ext=webhooks");
    await waitPanel("Webhooks");
    await waitFor(() => expect(location.search).toBe(""));
    dispose?.();
    container.innerHTML = "";
    setCapabilitiesForTests({ multiUser: false, extensions: {} });
    options = { extraFetch: (path) => /\/agents\/sage\/extensions$/.test(path)
      ? Response.json({ extensions: [{ ...exa, id: "webhooks", displayName: "Webhooks", tier: "bespoke-route", configRoutePath: "/agents/:agentId/extensions/webhooks" }] }) : undefined };
    mount("/chat/sage?panel=extensions&ext=webhooks");
    await waitFor(() => expect(container.textContent).toContain("This extension is not available on this gateway"));
    expect(location.search).toBe("?panel=extensions&ext=webhooks");
  });
});

describe("?mcp= on a chat route", () => {
  const server = { name: "my docs & more", type: "http", url: "https://docs.example/mcp", auth: "oauth", state: "connected", teamState: "connected" };
  const withServer = (path: string) => {
    if (path.startsWith("/api/mcp/servers?")) return Response.json({ servers: [server], canConfigureTeam: true });
    return undefined;
  };
  const capabilities = { multiUser: false, extensions: { mcp: true } };
  const back = () => container.querySelector<HTMLButtonElement>(".panel-surface-header .panel-surface-back")!;

  it("opens the settings of an encoded server name, keeps the address, and Back removes it", async () => {
    setCapabilitiesForTests(capabilities);
    options = { capabilities, extraFetch: withServer };
    mount("/chat/sage?panel=extensions&mcp=my%20docs%20%26%20more");
    await waitFor(() => expect(queryByRole(container, "heading", { name: "My docs & more" })).toBeTruthy());
    expect(new URLSearchParams(location.search).get("mcp")).toBe("my docs & more");
    back().click();
    await waitFor(() => expect(location.search).toBe(""));
    await waitFor(() => expect(queryByRole(container, "button", { name: "Configure My docs & more" })).toBeTruthy());
    getByRole(container, "button", { name: "Configure My docs & more" }).click();
    await waitFor(() => expect(new URLSearchParams(location.search).get("mcp")).toBe("my docs & more"));
  });

  it("shows the result of a sign-in once", async () => {
    setCapabilitiesForTests(capabilities);
    options = { capabilities, extraFetch: withServer };
    mount("/chat/sage?panel=extensions&mcp=my%20docs%20%26%20more&oauth=error&oauth_scope=team&oauth_error=Access%20refused");
    await waitFor(() => expect(container.textContent).toContain("Access refused"));
    await waitFor(() => expect(location.search).not.toContain("oauth"));
    back().click();
    await waitFor(() => expect(queryByRole(container, "button", { name: "Configure My docs & more" })).toBeTruthy());
    getByRole(container, "button", { name: "Configure My docs & more" }).click();
    await waitFor(() => expect(queryByRole(container, "heading", { name: "My docs & more" })).toBeTruthy());
    expect(container.textContent).not.toContain("Access refused");
  });

  it("puts no ext or mcp in the address for the add and catalog views", async () => {
    setCapabilitiesForTests(capabilities);
    options = { capabilities, extraFetch: withServer };
    mount("/chat/sage?keep=value&panel=extensions");
    await waitPanel("Extensions");
    for (const [name, heading] of [["Add custom extension", "Add custom extension"], ["Browse the catalog", "Catalog"]]) {
      (await waitFor(() => getByRole(container, "button", { name }))).click();
      await waitFor(() => expect(getByRole(container, "heading", { name: heading })).toBeTruthy());
      expect(location.search).toBe("?keep=value");
      back().click();
    }
  });

  it("keeps one of ext and mcp in the address", async () => {
    setCapabilitiesForTests(capabilities);
    options = { capabilities, extraFetch: withServer };
    mount("/chat/sage?panel=extensions&ext=exa&mcp=docs");
    await waitFor(() => expect(location.search).toBe("?panel=extensions&ext=exa"));
  });

  it("asks before close, another panel and another agent when a closed section has an edit", async () => {
    setCapabilitiesForTests(capabilities);
    options = { capabilities, extraFetch: (path) => path.startsWith("/api/mcp/servers?")
      ? Response.json({ servers: [server], canConfigureTeam: true, canEditLabels: true }) : undefined };
    mount("/chat/sage?panel=extensions&mcp=my%20docs%20%26%20more", { href: "/chat/pom%40ams", label: "Other agent" });
    const section = () => getByRole(container, "button", { name: "Name and description" });
    await waitFor(() => expect(section()).toBeTruthy());
    section().click();
    fireEvent.input(container.querySelector<HTMLInputElement>('input[maxlength="100"]')!, { target: { value: "Docs" } });
    section().click();
    const ask = async (leave: () => void) => {
      leave();
      const dialog = await waitFor(() => getByRole(document.body, "alertdialog"));
      (queryByRole(dialog, "button", { name: "Keep editing" }) as HTMLButtonElement).click();
      await waitFor(() => expect(queryByRole(document.body, "alertdialog")).toBeNull());
      expect(container.querySelector<HTMLInputElement>('input[maxlength="100"]')!.value).toBe("Docs");
    };
    await ask(() => getByRole(container, "button", { name: "Close panel" }).click());
    await ask(() => getByRole(container, "button", { name: /^Settings/ }).click());
    await ask(() => getByRole(container, "link", { name: "Other agent" }).click());
  });
});


describe("an old settings address", () => {
  const exa = { id: "exa", displayName: "Exa", description: "Search the web", enabled: true, configured: true, tier: "auto-form",
    configValues: {}, configJsonSchema: { type: "object", properties: {} } };
  const webhooks = { ...exa, id: "webhooks", displayName: "Webhooks", tier: "bespoke-route", configRoutePath: "/agents/:agentId/extensions/webhooks" };
  const server = { name: "my docs / more", type: "http", url: "https://docs.example/mcp", auth: "oauth", state: "connected", teamState: "connected" };
  const reads = (path: string) => {
    if (/\/agents\/sage\/extensions$/.test(path)) return Response.json({ extensions: [exa, webhooks] });
    if (path.startsWith("/api/mcp/servers?")) return Response.json({ servers: [server], canConfigureTeam: true });
    if (path === "/api/agents") return Response.json([{ id: "sage", name: "Sage" }]);
    return undefined;
  };
  const open = (path: string, extensions: Record<string, boolean>) => {
    const capabilities = { multiUser: false, extensions };
    setCapabilitiesForTests(capabilities);
    options = { capabilities, webhooks: extensions.webhooks === true, extraFetch: reads };
    mount(path);
  };

  it.each([
    ["/agents/sage/extensions/exa", "Exa", "?panel=extensions&ext=exa"],
    ["/agents/sage/extensions/exa/config", "Exa", "?panel=extensions&ext=exa"],
    ["/agents/sage/mcp-servers/my%20docs%20%2F%20more", "My docs / more", "?panel=extensions&mcp=my+docs+%2F+more"],
  ])("opens %s in the panel, in place of the old history entry", async (from, name, search) => {
    const entries = history.length;
    open(from, { mcp: true });
    await waitFor(() => expect(queryByRole(container, "heading", { name })).toBeTruthy());
    expect(location.pathname).toBe("/chat/sage");
    expect(location.search).toBe(search);
    expect(history.length).toBe(entries);
  });

  it("opens the Webhooks panel", async () => {
    open("/agents/sage/extensions/webhooks", { webhooks: true });
    await waitPanel("Webhooks");
    expect(location.pathname).toBe("/chat/sage");
  });

  it("shows Retry when the gateway of a linked agent cannot be read, then opens the Webhooks panel", async () => {
    let online = false;
    setCapabilitiesForTests({ multiUser: false });
    options = { agentId: "pom@ams", extraFetch: (path) => {
      if (path === "/api/agents") return Response.json([{ id: "pom@ams", name: "Sage", gateway: "ams" }]);
      if (path.endsWith("/api/capabilities")) {
        return online ? Response.json({ multiUser: false, extensions: { webhooks: true } }) : Response.json({ error: "offline" }, { status: 502 });
      }
      if (/\/agents\/pom%40ams\/extensions$/.test(path)) return Response.json({ extensions: [webhooks] });
      return undefined;
    } };
    mount("/agents/pom%40ams/extensions/webhooks");
    await waitFor(() => expect(container.textContent).toContain("Unable to read what the gateway of this agent offers"));
    online = true;
    getByRole(container, "button", { name: "Retry" }).click();
    await waitPanel("Webhooks");
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("says when the gateway does not load Webhooks", async () => {
    open("/agents/sage/extensions/webhooks", {});
    await waitFor(() => expect(container.textContent).toContain("This extension is not available on this gateway"));
  });
});
