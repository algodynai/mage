// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import { fireEvent, getAllByRole, getByRole, getByText, queryByRole, waitFor, within } from "@testing-library/dom";
import { MemoryRouter, Route } from "@solidjs/router";
import { ExtensionsPanel } from "./ExtensionsPanel";
import { createAgentExtensions } from "./agent-extensions";
import { createExtensionsView } from "./extensions-view";
import type { Requester } from "../../lib/requester";

const requester: Requester = {
  gateway: "studio", ready: true, unknown: false, multiUser: false,
  localClis: false, enableCronMonitoring: false, retry: () => undefined,
  isStaff: false, isSuperadmin: false, isExtensionEnabled: () => false,
};
const ext = { id: "atlas", displayName: "Atlas", enabled: true, configured: true,
  description: "Search the catalog", tier: "toggle-only" };
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("a linked agent switch saves on its gateway and keeps a recently disabled row", async () => {
  const calls: unknown[] = [];
  let finish: ((response: Response) => void) | undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      calls.push([path, JSON.parse(String(init.body))]);
      return new Promise<Response>((resolve) => { finish = resolve; });
    }
    return Response.json(path.endsWith("/top-extensions") ? { extensions: [], mcp: [], system: { extensions: [], mcp: [] } } : { extensions: [ext] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(() => "pif@studio", () => "studio", () => requester);
    return <ExtensionsPanel agentName="Pif" extensions={state} openPanel={() => undefined} />;
  }} /></MemoryRouter>, root);
  const control = await waitFor(() => getByRole(root, "switch", { name: "Atlas" }));
  fireEvent.click(control);
  await waitFor(() => expect(calls).toEqual([
    ["/api/relay/gateways/studio/api/agents/pif%40studio/extensions/atlas", { enabled: false }],
  ]));
  const pending = getByRole(root, "switch", { name: "Atlas" });
  expect(pending.getAttribute("aria-checked")).toBe("false");
  expect(pending.getAttribute("aria-busy")).toBe("true");
  finish?.(Response.json({ extensions: [{ ...ext, enabled: false }] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await waitFor(() => expect(getByRole(root, "switch", { name: "Atlas" }).hasAttribute("disabled")).toBe(false));
  expect(root.textContent).toContain("Off");

  fireEvent.click(getByRole(root, "switch", { name: "Atlas" }));
  await waitFor(() => expect(calls[1]).toEqual([
    "/api/relay/gateways/studio/api/agents/pif%40studio/extensions/atlas", { enabled: true },
  ]));
  finish?.(new Response("Incomplete settings", { status: 422 }));
  await waitFor(() => expect(getByRole(root, "alert").textContent).toMatch(/Couldn't turn Atlas on:/));
  expect(getByRole(root, "switch", { name: "Atlas" }).getAttribute("aria-checked")).toBe("false");

  fireEvent.click(getByRole(root, "switch", { name: "Atlas" }));
  await waitFor(() => expect(calls).toHaveLength(3));
  finish?.(Response.json({ extensions: [ext] }));
  await waitFor(() => expect(getByRole(root, "switch", { name: "Atlas" }).hasAttribute("disabled")).toBe(false));
  expect(getByRole(root, "switch", { name: "Atlas" }).getAttribute("aria-checked")).toBe("true");
});

test("a pending save does not delay a newly selected agent or overwrite its panel", async () => {
  let finish: ((response: Response) => void) | undefined;
  const [agent, selectAgent] = createSignal("pif");
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return new Promise<Response>((resolve) => { finish = resolve; });
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    return Response.json({ extensions: [path.includes("/pif/") ? ext : { ...ext, id: "grove", displayName: "Grove" }] });
  });
  vi.stubGlobal("fetch", fetcher);
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(agent, () => undefined, () => ({ ...requester, gateway: undefined }));
    return <ExtensionsPanel agentName={agent()} extensions={state} openPanel={() => undefined} />;
  }} /></MemoryRouter>, root);
  fireEvent.click(await waitFor(() => getByRole(root, "switch", { name: "Atlas" })));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  selectAgent("ash");
  await waitFor(() => expect(getByRole(root, "switch", { name: "Grove" }).getAttribute("aria-checked")).toBe("true"));
  finish?.(Response.json({ extensions: [{ ...ext, enabled: false }] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await waitFor(() => expect(getByRole(root, "switch", { name: "Grove" }).getAttribute("aria-checked")).toBe("true"));
  expect(getByRole(root, "heading", { name: "On for ash" })).toBeTruthy();
});

test("uses the shared MCP route and opens registered panels, with chat links until they register", async () => {
  const calls: unknown[] = [];
  const server = { name: "atlas", title: "Atlas MCP", shared: true, enabled: true, auth: "none", type: "http" };
  const top = { extensions: [], mcp: [], system: { extensions: [], mcp: [] } };
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      calls.push([path, JSON.parse(String(init.body))]);
      return Response.json({ server: { ...server, enabled: false } });
    }
    if (path.endsWith("/top-extensions")) return Response.json(top);
    if (path.includes("/api/mcp/servers?")) return Response.json({ servers: [server], canConfigureTeam: true });
    return Response.json({ extensions: [{ ...ext, id: "webhooks", displayName: "Webhooks" }] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  const open = vi.fn();
  const [registered, register] = createSignal(false);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(() => "pif@studio", () => "studio", () => ({
      ...requester, isExtensionEnabled: (id) => ["mcp", "scheduler", "webhooks"].includes(id),
    }));
    return <ExtensionsPanel agentName="Pif" extensions={state} hasPanel={() => registered()} openPanel={open} />;
  }} /></MemoryRouter>, root);
  const control = await waitFor(() => getByRole(root, "switch", { name: "Atlas MCP" }));
  expect(getByRole(root, "button", { name: "Configure Atlas MCP" })).toBeTruthy();
  expect(queryByRole(root, "link", { name: "Configure Atlas MCP" })).toBeNull();
  expect(getByRole(root, "link", { name: "Open Scheduler" }).getAttribute("href")).toBe("/chat/pif%40studio?panel=jobs");
  expect(getByRole(root, "link", { name: "Open Webhooks" }).getAttribute("href")).toBe("/chat/pif%40studio?panel=webhooks");
  expect(queryByRole(root, "switch", { name: "Webhooks" })).toBeNull();
  register(true);
  fireEvent.click(getByRole(root, "button", { name: "Open Scheduler" }));
  fireEvent.click(getByRole(root, "button", { name: "Open Webhooks" }));
  expect(open.mock.calls).toEqual([["jobs"], ["webhooks"]]);
  fireEvent.click(control);
  await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
  expect(calls).toEqual([["/api/relay/gateways/studio/api/mcp/servers/shared?agent=pif%40studio&server=atlas", { enabled: false }]]);
  expect(control.getAttribute("aria-checked")).toBe("false");
});

test("retries a failed catalog load and then shows the empty state", async () => {
  let failed = false;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (!failed) {
      failed = true;
      return new Response(null, { status: 503 });
    }
    return Response.json({ extensions: [] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(() => "pif", () => undefined, () => ({ ...requester, gateway: undefined }));
    return <ExtensionsPanel agentName="Pif" extensions={state} openPanel={() => undefined} />;
  }} /></MemoryRouter>, root);
  expect(getByRole(root, "status").textContent).toBe("Loading extensions…");
  const retry = await waitFor(() => getByRole(root, "button", { name: "Try again" }));
  expect(getByRole(root, "alert").textContent).toBe("Could not load extensions.");
  fireEvent.click(retry);
  await waitFor(() => expect(root.textContent).toContain("No extensions are on for Pif yet."));
});

test.each([undefined, "studio"])("adds a shared server and a toggle extension on gateway %s", async (gateway) => {
  const agentId = gateway ? "pif@studio" : "pif";
  const prefix = gateway ? "/api/relay/gateways/studio" : "";
  const server = { name: "cedar", title: "Cedar MCP", shared: true, enabled: false, auth: "none", type: "http" };
  const writes: unknown[] = [];
  let finish: ((response: Response) => void) | undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      writes.push([path, JSON.parse(String(init.body))]);
      return Response.json({ server: { ...server, enabled: true } });
    }
    if (init?.method === "PATCH") {
      writes.push([path, JSON.parse(String(init.body))]);
      return new Promise<Response>((resolve) => { finish = resolve; });
    }
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.includes("/api/mcp/servers?")) return Response.json({ servers: [server], canConfigureTeam: true });
    return Response.json({ extensions: [{ ...ext, enabled: false }] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(() => agentId, () => gateway, () => ({
      ...requester, gateway, isExtensionEnabled: (id) => id === "mcp",
    }));
    return <ExtensionsPanel agentName="Pif" extensions={state} openPanel={() => undefined} />;
  }} /></MemoryRouter>, root);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Add Cedar MCP" })));
  await waitFor(() => expect(getByRole(root, "switch", { name: "Cedar MCP" }).getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(getByRole(root, "button", { name: "Add Atlas" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(getByRole(root, "button", { name: "Adding Atlas…" }).hasAttribute("disabled")).toBe(true);
  finish?.(new Response("Unavailable", { status: 503 }));
  await waitFor(() => expect(getByRole(root, "alert").textContent).toContain("Couldn't add Atlas:"));
  expect(getByRole(root, "button", { name: "Add Atlas" }).hasAttribute("disabled")).toBe(false);
  fireEvent.click(getByRole(root, "button", { name: "Add Atlas" }));
  await waitFor(() => expect(writes).toEqual([
    [prefix + "/api/mcp/servers/shared?agent=" + encodeURIComponent(agentId) + "&server=cedar", { enabled: true }],
    [prefix + "/api/agents/" + encodeURIComponent(agentId) + "/extensions/atlas", { enabled: true }],
    [prefix + "/api/agents/" + encodeURIComponent(agentId) + "/extensions/atlas", { enabled: true }],
  ]));
  finish?.(Response.json({ extensions: [ext] }));
  await waitFor(() => expect(getByRole(root, "switch", { name: "Atlas" }).getAttribute("aria-checked")).toBe("true"));
  expect(queryByRole(root, "button", { name: "Add Atlas" })).toBeNull();
  expect(root.textContent).toContain("Nothing else to add to Pif.");
});

test.each([undefined, "studio"])("connects an account notice in a popup on gateway %s", async (gateway) => {
  const agentId = gateway ? "pif@studio" : "pif";
  const providerUrl = "https://accounts.example/authorize";
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockReturnValueOnce(null).mockImplementation(() => popup as unknown as Window);
  const remoteStart = vi.fn();
  const statusRead = vi.fn();
  const oauth = { ...ext, oauth: { provider: "atlas", scopes: ["team.read"], personalScopes: ["own.read"] } };
  let connected = false;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/relay/oauth/start") {
      remoteStart(JSON.parse(String(init?.body)));
      return Response.json({ authorizationUrl: providerUrl });
    }
    if (path.includes("/api/oauth/atlas/status")) {
      statusRead(path);
      if (popup.location.href) connected = true;
      return Response.json({ connected, provider: "atlas", scopes: ["own.read"] });
    }
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    return Response.json({ extensions: [{ ...oauth, oauthConnected: connected }] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  try {
    dispose = render(() => <MemoryRouter><Route path="/" component={() => {
      const state = createAgentExtensions(() => agentId, () => gateway, () => ({
        ...requester, gateway, multiUser: true, isSuperadmin: true, user: { id: "ada" },
      }));
      return <ExtensionsPanel agentName="Pif" extensions={state} openPanel={() => undefined} />;
    }} /></MemoryRouter>, root);
    const connect = await waitFor(() => getByRole(root, "button", { name: "Connect" }));
    fireEvent.click(connect);
    expect(getByRole(root, "alert").textContent).toContain("The browser blocked the sign-in window.");
    fireEvent.click(getByRole(root, "button", { name: "Connect" }));
    expect(getByRole(root, "button", { name: "Waiting for sign-in…" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(getByRole(root, "button", { name: "Cancel" }));
    expect(popup.close).toHaveBeenCalledTimes(1);
    fireEvent.click(getByRole(root, "button", { name: "Connect" }));
    await waitFor(() => expect(getByRole(root, "button", { name: "Configure Atlas" })).toBeTruthy());
    expect(open).toHaveBeenCalledTimes(3);
    expect(statusRead).toHaveBeenCalledWith(
      (gateway ? "/api/relay/gateways/studio" : "") + "/api/oauth/atlas/status?agent=" + encodeURIComponent(agentId) + "&scope=personal",
    );
    if (gateway) {
      expect(remoteStart).toHaveBeenCalledWith({ gateway: "studio", agentId: "pif@studio", scope: "personal", kind: "core", provider: "atlas", scopes: ["own.read"] });
      expect(popup.location.href).toBe(providerUrl);
    } else {
      expect(popup.location.href).toBe(window.location.origin + "/api/oauth/atlas/authorize?agent=pif&scopes=own.read&scope=personal");
    }
    expect(queryByRole(root, "button", { name: "Connect" })).toBeNull();
  } finally {
    open.mockRestore();
  }
});

test.each([undefined, "studio"])("an account notice signs in with the default browser in the desktop app, gateway %s", async (gateway) => {
  const agentId = gateway ? "pif@studio" : "pif";
  document.documentElement.setAttribute("data-mage-desktop", "");
  const providerUrl = "https://accounts.example/authorize";
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const starts: string[] = [];
  let connected = false;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/relay/oauth/start") {
      starts.push(String(init?.body));
      return Response.json({ authorizationUrl: providerUrl });
    }
    if (path.startsWith("/api/oauth/atlas/authorize")) {
      starts.push(path);
      return Response.json({ authorizationUrl: providerUrl });
    }
    if (path.includes("/api/oauth/atlas/status")) return Response.json({ connected, provider: "atlas", scopes: ["read"] });
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    return Response.json({ extensions: [{ ...ext, oauth: { provider: "atlas", scopes: ["read"] }, oauthConnected: connected }] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  try {
    dispose = render(() => <MemoryRouter><Route path="/" component={() => {
      const state = createAgentExtensions(() => agentId, () => gateway, () => ({ ...requester, gateway }));
      return <ExtensionsPanel agentName="Pif" extensions={state} openPanel={() => undefined} />;
    }} /></MemoryRouter>, root);
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Connect" })));
    expect(getByRole(root, "status").textContent).toBe("Finish sign-in in your browser…");
    expect(root.textContent).not.toContain("can use it once you connect");
    expect(getByRole(root, "button", { name: "Waiting for sign-in…" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(open.mock.calls).toEqual([[providerUrl, "_blank", "noopener,noreferrer"]]));
    expect(starts).toEqual([gateway
      ? JSON.stringify({ gateway: "studio", agentId: "pif@studio", scope: "team", kind: "core", provider: "atlas", scopes: ["read"] })
      : "/api/oauth/atlas/authorize?agent=pif&scopes=read&scope=team"]);
    fireEvent.click(getByRole(root, "button", { name: "Cancel" }));
    expect(root.textContent).toContain("Pif can use it once you connect.");
    fireEvent.click(getByRole(root, "button", { name: "Connect" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    connected = true;
    await waitFor(() => expect(getByRole(root, "button", { name: "Configure Atlas" })).toBeTruthy(), { timeout: 4_000 });
    await waitFor(() => expect(queryByRole(root, "button", { name: "Connect" })).toBeNull());
    expect(queryByRole(root, "alert")).toBeNull();
  } finally {
    document.documentElement.removeAttribute("data-mage-desktop");
    open.mockRestore();
  }
});

test("keeps OAuth setup in the panel until Done, then shows the enabled extension", async () => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  let enabled = false;
  let enableAttempts = 0;
  let connected = false;
  const catalog = () => Response.json({ extensions: [{
    ...ext, enabled, oauthConnected: connected, oauth: { provider: "atlas", scopes: ["read"] },
  }] });
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes("/api/oauth/atlas/status")) {
      if (popup.location.href) connected = true;
      return Response.json({ connected, provider: "atlas", scopes: ["read"] });
    }
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path === "/api/agents/pif/extensions/atlas" && init?.method === "PATCH") {
      expect(JSON.parse(String(init.body))).toEqual({ enabled: true });
      if (++enableAttempts === 1) return new Response("Agent is temporarily read-only.", { status: 409 });
      enabled = true;
    }
    return catalog();
  });
  const root = document.createElement("div");
  const view = createExtensionsView();
  document.body.append(root);
  try {
    dispose = render(() => <MemoryRouter><Route path="/" component={() => {
      const state = createAgentExtensions(() => "pif", () => undefined, () => ({ ...requester, gateway: undefined }));
      return <ExtensionsPanel agentName="Pif" extensions={state} view={view} openPanel={() => undefined} />;
    }} /></MemoryRouter>, root);
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Add Atlas" })));
    expect(getByRole(root, "heading", { name: "Add Atlas" })).toBeTruthy();
    expect(queryByRole(root, "button", { name: "Done" })).toBeNull();
    view.close();
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Add Atlas" })));
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Connect Atlas" })));
    await waitFor(() => expect(getByRole(root, "alert").textContent).toContain("Failed to update extension"));
    expect(queryByRole(root, "button", { name: "Done" })).toBeNull();
    window.dispatchEvent(new Event("focus"));
    const done = await waitFor(() => getByRole(root, "button", { name: "Done" }));
    expect(popup.location.href).toBe(window.location.origin + "/api/oauth/atlas/authorize?agent=pif&scopes=read&scope=team");
    expect(queryByRole(root, "heading", { name: "On for Pif" })).toBeNull();
    fireEvent.click(done);
    await waitFor(() => expect(getByRole(root, "button", { name: "Configure Atlas" })).toBeTruthy());
    expect(root.textContent).toContain("Nothing else to add to Pif.");
  } finally {
    open.mockRestore();
  }
});

test.each([false, true])("uses a popup for a local custom MCP server in multi-user mode %s", async (multiUser) => {
  const who = { ...requester, gateway: undefined, multiUser, isExtensionEnabled: (id: string) => id === "mcp" };
  const [requesterState, setRequester] = createSignal<Requester>(multiUser ? { ...who, ready: false } : who);
  const authorize = "https://accounts.example/custom";
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  const post = vi.fn();
  const server = { name: "cedar", title: "Cedar MCP", url: "https://cedar.example/mcp", auth: "oauth", type: "http" };
  let added = false;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/mcp/servers?agent=pif" && init?.method === "POST") {
      post(JSON.parse(String(init.body)));
      added = true;
      return Response.json({ server, authorizationUrl: authorize });
    }
    if (path.includes("/api/mcp/oauth/status")) return Response.json({ servers: [{ name: "cedar", state: "connected" }] });
    if (path.includes("/api/mcp/servers?")) return Response.json({
      canConfigureTeam: true, servers: added ? [{ ...server, teamState: "connected" }] : [],
    });
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    return Response.json({ extensions: [] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  try {
    dispose = render(() => <MemoryRouter><Route path="/" component={() => {
      const state = createAgentExtensions(() => "pif", () => undefined, requesterState);
      return <ExtensionsPanel agentName="Pif" extensions={state} openPanel={() => undefined} />;
    }} /></MemoryRouter>, root);
    if (multiUser) setRequester({ ...who, user: { id: "ada" } });
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Add custom extension" })));
    if (multiUser) expect(getByRole(root, "radio", { name: "Just me" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.input(getByRole(root, "textbox", { name: "MCP server URL" }), { target: { value: "https://cedar.example/mcp" } });
    fireEvent.click(getByRole(root, "button", { name: "Add and connect" }));
    await waitFor(() => expect(popup.location.href).toBe(authorize));
    expect(post).toHaveBeenCalledWith({ url: "https://cedar.example/mcp", credentialScope: multiUser ? "personal" : "team" });
    expect(queryByRole(document.body, "dialog")).toBeNull();
    await waitFor(() => expect(getByRole(root, "button", { name: "Configure Cedar MCP" })).toBeTruthy());
  } finally {
    open.mockRestore();
  }
});

test.each([undefined, "studio"])("reconnects an expired MCP account and refreshes the notice on gateway %s", async (gateway) => {
  const agentId = gateway ? "pif@studio" : "pif";
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  const read = vi.fn();
  const remoteStart = vi.fn();
  const providerUrl = "https://accounts.example/mcp";
  let connected = false;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/relay/oauth/start") {
      remoteStart(JSON.parse(String(init?.body)));
      return Response.json({ authorizationUrl: providerUrl });
    }
    if (path.includes("/api/mcp/oauth/status")) {
      read(path);
      if (popup.location.href) connected = true;
      return Response.json({ servers: [{ name: "cedar", state: connected ? "connected" : "needs_reconnect" }] });
    }
    if (path.includes("/api/mcp/servers?")) return Response.json({
      canConfigureTeam: true, servers: [{
        name: "cedar", title: "Cedar MCP", url: "https://cedar.example/mcp", auth: "oauth", type: "http",
        teamState: connected ? "connected" : "needs_reconnect",
      }],
    });
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    return Response.json({ extensions: [] });
  });
  const root = document.createElement("div");
  document.body.append(root);
  try {
    dispose = render(() => <MemoryRouter><Route path="/" component={() => {
      const state = createAgentExtensions(() => agentId, () => gateway, () => ({
        ...requester, gateway, isExtensionEnabled: (id) => id === "mcp",
      }));
      return <ExtensionsPanel agentName="Pif" extensions={state} openPanel={() => undefined} />;
    }} /></MemoryRouter>, root);
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Reconnect" })));
    await waitFor(() => expect(getByRole(root, "button", { name: "Configure Cedar MCP" })).toBeTruthy());
    if (gateway) {
      expect(read).toHaveBeenCalledWith("/api/relay/gateways/studio/api/mcp/oauth/status?agent=pif%40studio&scope=team");
      expect(remoteStart).toHaveBeenCalledOnce();
      expect(remoteStart).toHaveBeenCalledWith({ gateway: "studio", agentId: "pif@studio", scope: "team", kind: "mcp", server: "cedar" });
      expect(popup.location.href).toBe(providerUrl);
    } else {
      expect(read).toHaveBeenCalledWith("/api/mcp/oauth/status?agent=pif&scope=team");
      expect(popup.location.href).toBe(window.location.origin + "/api/mcp/oauth/authorize?agent=pif&server=cedar&scope=team");
    }
    expect(popup.close).toHaveBeenCalledOnce();
    expect(queryByRole(root, "button", { name: "Reconnect" })).toBeNull();
  } finally {
    open.mockRestore();
  }
});

// ── Connections tab (ALG-1090) ──────────────────────────────────────────────

type ConnectionsRouteOptions = {
  connections?: unknown[] | (() => Response | Promise<Response>);
  catalog?: unknown[];
  mcp?: { servers?: unknown[]; canConfigureTeam?: boolean };
  top?: unknown;
  teamStatus?: unknown[] | (() => Response | Promise<Response>);
  personalStatus?: unknown[] | (() => Response | Promise<Response>);
  live?: (name: string, url: string) => Response | Promise<Response> | undefined;
  disconnect?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
};

function connectionRoutes(options: ConnectionsRouteOptions = {}) {
  return (url: string, init?: RequestInit): Response | Promise<Response> => {
    if (init?.method === "DELETE" || url.includes("/api/mcp/oauth/disconnect")) {
      return options.disconnect?.(url, init) ?? Response.json({ ok: true });
    }
    if (url.includes("/api/agents/") && url.endsWith("/connections")) {
      const value = options.connections;
      return typeof value === "function" ? value() : Response.json({ connections: value ?? [] });
    }
    if (url.includes("/api/mcp/oauth/status")) {
      const scope = new URL(url, "http://x").searchParams.get("scope");
      const value = scope === "personal" ? options.personalStatus : options.teamStatus;
      return typeof value === "function" ? value() : Response.json({ servers: value ?? [] });
    }
    if (url.includes("/api/mcp/servers?")) {
      const query = new URL(url, "http://x").searchParams;
      const name = query.get("server");
      if (name && query.get("live") !== "0") {
        const answer = options.live?.(name, url);
        if (answer) return answer;
        return Response.json({ servers: options.mcp?.servers ?? [], canConfigureTeam: options.mcp?.canConfigureTeam ?? true });
      }
      return Response.json({ servers: options.mcp?.servers ?? [], canConfigureTeam: options.mcp?.canConfigureTeam ?? true });
    }
    if (url.includes("/api/agents/") && url.endsWith("/extensions")) {
      return Response.json({ extensions: options.catalog ?? [] });
    }
    if (url.endsWith("/top-extensions")) {
      return Response.json(options.top ?? { extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    }
    return new Response(null, { status: 404 });
  };
}

function mountConnectionsPanel(options: {
  requester?: Partial<Requester>;
  agentId?: string;
  gateway?: string;
  agentName?: string;
  tab?: "extensions" | "connections";
  fetch: (url: string, init?: RequestInit) => Response | Promise<Response>;
}) {
  const agentId = options.agentId ?? "pif";
  const gateway = options.gateway;
  const view = createExtensionsView();
  view.setTab(options.tab ?? "extensions");
  const who: Requester = {
    ...requester,
    gateway,
    ready: true,
    ...options.requester,
    isExtensionEnabled: options.requester?.isExtensionEnabled ?? (() => false),
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => options.fetch(url, init));
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(() => agentId, () => gateway, () => who);
    return <ExtensionsPanel agentName={options.agentName ?? "Pif"} extensions={state} view={view} openPanel={() => undefined} />;
  }} /></MemoryRouter>, root);
  return { root, view, setTab: view.setTab };
}

function onConnections() {
  const view = createExtensionsView();
  view.setTab("connections");
  return view;
}

const catalogEntry = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, displayName: id, description: "Does things", enabled: true, configured: true,
  builtIn: false, configurable: true, missingConfig: [], managedAtRoot: false, configJsonSchema: null,
  requiredSecrets: [], advancedConfigFields: [], configValues: {}, configRoutePath: null,
  oauth: null, tier: "auto-form", ...overrides,
});

test("opens on Extensions, switches to Connections, and hides the switch in the setup view", async () => {
  const atlas = catalogEntry("atlas", { displayName: "Atlas", enabled: false, configured: false });
  const { root, view } = mountConnectionsPanel({ fetch: connectionRoutes({ catalog: [atlas] }) });
  expect(getByRole(root, "tablist", { name: "Show" })).toBeTruthy();
  expect(getByRole(root, "tab", { name: "Extensions" }).getAttribute("aria-selected")).toBe("true");
  expect(getByRole(root, "tab", { name: "Connections" }).getAttribute("aria-selected")).toBe("false");
  fireEvent.click(getByRole(root, "tab", { name: "Connections" }));
  expect(getByRole(root, "tab", { name: "Connections" }).getAttribute("aria-selected")).toBe("true");
  await waitFor(() => getByText(root, /No accounts connected to Pif/));
  expect(getByRole(root, "tabpanel")).toBeTruthy();

  fireEvent.click(getByRole(root, "tab", { name: "Extensions" }));
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Add Atlas" })));
  expect(getByRole(root, "heading", { name: "Add Atlas" })).toBeTruthy();
  expect(queryByRole(root, "tablist", { name: "Show" })).toBeNull();
  view.close();
  await waitFor(() => getByRole(root, "tablist", { name: "Show" }));
});

test("opening with tab=\"connections\" shows the Connections view directly", async () => {
  const { root } = mountConnectionsPanel({ tab: "connections", fetch: connectionRoutes() });
  expect(getByRole(root, "tab", { name: "Connections" }).getAttribute("aria-selected")).toBe("true");
  await waitFor(() => getByText(root, /No accounts connected to Pif/));
});

test("shows the reconnect dot and count for a team admin, not for a member, and not while loading", async () => {
  const connections = [
    { kind: "oauth", id: "notion", name: "notion", personal: false, team: true, needsReconnect: { personal: false, team: true } },
    { kind: "extension", id: "exa", name: "Exa", personal: true, team: false },
  ];
  const admin = mountConnectionsPanel({
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" } },
    fetch: connectionRoutes({ connections }),
  });
  const tab = await waitFor(() => getByRole(admin.root, "tab", { name: "Connections (1 needs reconnecting)" }));
  expect(tab.querySelector(".panel-connections-dot")?.getAttribute("aria-hidden")).toBe("true");
  dispose?.(); document.body.replaceChildren();

  const member = mountConnectionsPanel({
    requester: { multiUser: true, isSuperadmin: false, user: { id: "bob" } },
    fetch: connectionRoutes({ connections, catalog: [catalogEntry("notion", { canConfigureTeam: false })] }),
  });
  fireEvent.click(await waitFor(() => getByRole(member.root, "tab", { name: "Connections" })));
  await waitFor(() => expect(member.root.textContent).toContain("Notion"));
  expect(member.root.querySelector(".panel-connections-dot")).toBeNull();
  expect(getByRole(member.root, "img", { name: "Whole team: needs reconnecting" })).toBeTruthy();
  dispose?.(); document.body.replaceChildren();

  let resolveConnections: ((response: Response) => void) | undefined;
  const loading = mountConnectionsPanel({
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" } },
    fetch: connectionRoutes({
      connections: () => new Promise<Response>((resolve) => { resolveConnections = resolve; }),
    }),
  });
  expect(getByRole(loading.root, "tab", { name: "Connections" })).toBeTruthy();
  expect(loading.root.querySelector(".panel-connections-dot")).toBeNull();
  resolveConnections!(Response.json({ connections: [connections[0]] }));
  await waitFor(() => getByRole(loading.root, "tab", { name: "Connections (1 needs reconnecting)" }));
});

test("lists sign-ins, API keys and MCP in order with scope states, logos, tooltips and own-grant Disconnect", async () => {
  const catalog = [
    catalogEntry("googleDrive", { displayName: "Google Drive", oauth: { provider: "google", scopes: [] }, iconDataUri: "data:google" }),
    catalogEntry("exa", { displayName: "Exa", iconDataUri: "data:exa" }),
  ];
  const servers = [{ name: "notion", title: "Notion MCP", type: "http", url: "https://notion.test/mcp", auth: "oauth", state: "connected", readOnly: false, iconUrl: "data:notion" }];
  const { root } = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" }, isExtensionEnabled: (id) => id === "mcp" },
    fetch: connectionRoutes({
      connections: [
        { kind: "oauth", id: "google", name: "google", personal: true, team: false },
        { kind: "extension", id: "exa", name: "exa", personal: false, team: true },
      ],
      teamStatus: [{ name: "notion", auth: "oauth", state: "needs_reconnect" }],
      personalStatus: [{ name: "notion", auth: "oauth", state: "connected" }],
      catalog,
      mcp: { servers, canConfigureTeam: true },
      live: () => Response.json({ servers, canConfigureTeam: true }),
    }),
  });
  await waitFor(() => expect(getAllByRole(root, "listitem").length).toBe(3));
  const items = getAllByRole(root, "listitem");
  expect(items.map((item) => within(item).getByText(/^(Google|Exa|Notion)$/).textContent)).toEqual(["Google", "Exa", "Notion"]);
  expect(within(items[0]).getByText("Account sign-in")).toBeTruthy();
  expect(within(items[0]).getByRole("img", { name: "Just me: connected" })).toBeTruthy();
  expect(within(items[0]).getByRole("img", { name: "Whole team: not connected" })).toBeTruthy();
  await waitFor(() => expect([items[0].querySelector(".extensions-logo img")?.getAttribute("src"), items[1].querySelector(".extensions-logo img")?.getAttribute("src"), items[2].querySelector(".extensions-logo img")?.getAttribute("src")])
    .toEqual(["data:google", "data:exa", "data:notion"]));
  expect(within(items[1]).getByText("API credentials")).toBeTruthy();
  expect(within(items[1]).getByRole("img", { name: "Just me: not connected" })).toBeTruthy();
  expect(within(items[1]).getByRole("img", { name: "Whole team: connected" })).toBeTruthy();
  expect(within(items[1]).queryByRole("button", { name: /Disconnect/ })).toBeNull();
  expect(within(items[2]).getByText("MCP server")).toBeTruthy();
  expect(within(items[2]).getByRole("img", { name: "Just me: connected" })).toBeTruthy();
  expect(within(items[2]).getByRole("img", { name: "Whole team: needs reconnecting" })).toBeTruthy();

  const googleDisconnect = within(items[0]).getByRole("button", { name: "Disconnect your own Google connection" });
  fireEvent(googleDisconnect, Object.assign(new Event("pointerover"), { pointerType: "mouse" }));
  expect(getByRole(document.body, "tooltip").textContent).toBe("Remove your own connectionYour requests can’t use Google until you connect again");
  fireEvent(googleDisconnect, Object.assign(new Event("pointerout"), { pointerType: "mouse" }));
  const notionDisconnect = within(items[2]).getByRole("button", { name: "Disconnect your own Notion connection" });
  fireEvent(notionDisconnect, Object.assign(new Event("pointerover"), { pointerType: "mouse" }));
  expect(getByRole(document.body, "tooltip").textContent).toBe("Remove your own connectionThe team connection stays");
});

test("single-user shows one status per row, never Not connected, and no Disconnect", async () => {
  const servers = [{ name: "notion", title: "Notion MCP", type: "http", url: "https://notion.test/mcp", auth: "oauth", state: "needs_reconnect", readOnly: false }];
  const { root } = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: false, ready: true, unknown: false, isExtensionEnabled: (id) => id === "mcp" },
    fetch: connectionRoutes({
      connections: [{ kind: "oauth", id: "google", name: "google", personal: false, team: true, needsReconnect: { personal: false, team: false } }],
      teamStatus: [{ name: "notion", auth: "oauth", state: "needs_reconnect" }],
      mcp: { servers, canConfigureTeam: true },
      live: () => Response.json({ servers }),
    }),
  });
  await waitFor(() => expect(getAllByRole(root, "listitem").length).toBe(2));
  expect(getByRole(root, "tab", { name: "Connections (1 needs reconnecting)" })).toBeTruthy();
  const items = getAllByRole(root, "listitem");
  expect(within(items[0]).getByRole("img", { name: "Connected: connected" })).toBeTruthy();
  expect(within(items[1]).getByRole("img", { name: "Needs reconnecting" })).toBeTruthy();
  expect(root.textContent).not.toContain("Just me");
  expect(root.textContent).not.toContain("Whole team");
  expect(root.textContent).not.toContain("Not connected");
  expect(queryByRole(root, "button", { name: /^Disconnect/ })).toBeNull();
});

test("disconnects an own grant with a busy state, refreshes, and shows a disconnect error", async () => {
  let connectionsCalls = 0;
  let finishGoogle: ((response: Response) => void) | undefined;
  const { root } = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" } },
    fetch: (url, init) => {
      if (url.endsWith("/connections")) {
        connectionsCalls++;
        return Response.json({ connections: connectionsCalls === 1
          ? [
            { kind: "oauth", id: "google", name: "google", personal: true, team: true },
            { kind: "extension", id: "exa", name: "exa", personal: true, team: true },
          ]
          : [{ kind: "extension", id: "exa", name: "exa", personal: true, team: true }] });
      }
      if (init?.method === "DELETE") {
        if (url.endsWith("/connections/oauth/google")) return new Promise<Response>((resolve) => { finishGoogle = resolve; });
        return new Response(null, { status: 500 });
      }
      return connectionRoutes()(url, init);
    },
  });
  await waitFor(() => expect(getAllByRole(root, "listitem").length).toBe(2));
  fireEvent.click(getByRole(root, "button", { name: "Disconnect your own Google connection" }));
  await waitFor(() => expect(getByRole(root, "button", { name: "Disconnect your own Google connection" }).textContent).toBe("Disconnecting…"));
  expect(getByRole(root, "button", { name: "Disconnect your own Google connection" }).hasAttribute("disabled")).toBe(true);
  expect(getByRole(root, "button", { name: "Disconnect your own Exa connection" }).hasAttribute("disabled")).toBe(true);
  finishGoogle!(Response.json({ ok: true }));
  await waitFor(() => expect(root.textContent).not.toContain("Google"));
  expect(connectionsCalls).toBe(2);
  const exaButton = await waitFor(() => {
    const button = getByRole(root, "button", { name: "Disconnect your own Exa connection" });
    expect(button.hasAttribute("disabled")).toBe(false);
    return button;
  });
  fireEvent.click(exaButton);
  await waitFor(() => expect(getByRole(root, "alert").textContent).toContain("Failed to disconnect personal connection"));
  expect(getByRole(root, "button", { name: "Disconnect your own Exa connection" }).hasAttribute("disabled")).toBe(false);
});

test("opens the settings of each row with a matching extension or MCP server, and has no page link", async () => {
  const catalog = [
    catalogEntry("googleDrive", { enabled: false, oauth: { provider: "google", scopes: [] } }),
    catalogEntry("gmail", { enabled: true, tier: "bespoke-route", configRoutePath: "/agents/pif/gmail", oauth: { provider: "google", scopes: [] } }),
    catalogEntry("exa", { displayName: "Exa" }),
  ];
  const servers = [{ name: "notion", title: "Notion MCP", type: "http", url: "https://notion.test/mcp", auth: "oauth", state: "connected", readOnly: false }];
  const { root } = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" }, isExtensionEnabled: (id) => id === "mcp" || id === "gmail" },
    fetch: connectionRoutes({
      connections: [
        { kind: "oauth", id: "google", name: "google", personal: true, team: true },
        { kind: "oauth", id: "slack", name: "slack", personal: true, team: false },
        { kind: "extension", id: "exa", name: "exa", personal: true, team: true },
      ],
      teamStatus: [{ name: "notion", auth: "oauth", state: "connected" }],
      personalStatus: [{ name: "notion", auth: "oauth", state: "connected" }],
      catalog,
      mcp: { servers, canConfigureTeam: true },
      live: () => Response.json({ servers }),
    }),
  });
  await waitFor(() => expect(getAllByRole(root, "listitem").length).toBe(4));
  const items = getAllByRole(root, "listitem");
  expect(within(items[0]).getByRole("button", { name: "Configure Google" })).toBeTruthy();
  expect(within(items[0]).queryByRole("link")).toBeNull();
  expect(within(items[1]).queryByRole("link")).toBeNull();
  expect(within(items[1]).getByRole("button", { name: "Disconnect your own Slack connection" })).toBeTruthy();
  expect(within(items[2]).getByRole("button", { name: "Configure Exa" })).toBeTruthy();
  expect(within(items[2]).queryByRole("link")).toBeNull();
  expect(within(items[3]).queryByRole("link")).toBeNull();
  expect(within(items[3]).getByRole("button", { name: "Configure Notion" })).toBeTruthy();
  // The Google connection opens the enabled Gmail, not the disabled Drive.
  within(items[0]).getByRole("button", { name: "Configure Google" }).click();
  await waitFor(() => expect(queryByRole(root, "heading", { name: "gmail" })).toBeTruthy());
});

test("row settings and disconnect use a linked agent's qualified id and relay", async () => {
  const catalog = [
    catalogEntry("googleDrive", { oauth: { provider: "google", scopes: [] } }),
    catalogEntry("exa", { displayName: "Exa" }),
  ];
  let deleted: string | undefined;
  const { root } = mountConnectionsPanel({
    tab: "connections",
    agentId: "pif@studio",
    gateway: "studio",
    requester: { gateway: "studio", multiUser: true, isSuperadmin: true, ready: true, unknown: false, user: { id: "alice" } },
    fetch: (url, init) => {
      if (init?.method === "DELETE") { deleted = url; return Response.json({ ok: true }); }
      return connectionRoutes({
        connections: [
          { kind: "oauth", id: "google", name: "google", personal: true, team: true },
          { kind: "extension", id: "exa", name: "exa", personal: true, team: true },
        ],
        catalog,
      })(url, init);
    },
  });
  await waitFor(() => expect(getAllByRole(root, "listitem").length).toBe(2));
  const items = getAllByRole(root, "listitem");
  expect(within(items[0]).getByRole("button", { name: "Configure Google" })).toBeTruthy();
  expect(within(items[1]).getByRole("button", { name: "Configure Exa" })).toBeTruthy();
  fireEvent.click(within(items[0]).getByRole("button", { name: "Disconnect your own Google connection" }));
  await waitFor(() => expect(deleted).toBe("/api/relay/gateways/studio/api/agents/pif%40studio/connections/oauth/google"));
});

test("shows Loading connections while the main list is pending", () => {
  const { root } = mountConnectionsPanel({ tab: "connections", fetch: connectionRoutes({ connections: () => new Promise<Response>(() => {}) }) });
  expect(getByRole(root, "status").textContent).toBe("Loading connections…");
  expect(root.querySelector(".panel-connections-dot")).toBeNull();
});

test("shows a main-list error with Retry, then the list", async () => {
  let connectionsCalls = 0;
  const { root } = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: true, user: { id: "alice" } },
    fetch: (url, init) => {
      if (url.endsWith("/connections")) {
        connectionsCalls++;
        if (connectionsCalls === 1) return new Response(null, { status: 503 });
        return Response.json({ connections: [{ kind: "oauth", id: "google", name: "google", personal: true, team: false }] });
      }
      return connectionRoutes()(url, init);
    },
  });
  await waitFor(() => expect(getByRole(root, "alert").textContent).toContain("Couldn’t load connections."));
  expect(root.querySelector(".panel-connections-dot")).toBeNull();
  fireEvent.click(getByRole(root, "button", { name: "Retry" }));
  await waitFor(() => expect(root.textContent).toContain("Google"));
  expect(connectionsCalls).toBe(2);
});

test("shows main rows while MCP loads, reports an MCP failure with Retry, and shows none connected only after both load", async () => {
  let teamCalls = 0;
  let resolveTeam: ((response: Response) => void) | undefined;
  const servers = [{ name: "notion", title: "Notion MCP", type: "http", url: "https://notion.test/mcp", auth: "oauth", state: "connected", readOnly: false }];
  const { root } = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: true, user: { id: "alice" }, isExtensionEnabled: (id) => id === "mcp" },
    fetch: (url, init) => {
      if (url.includes("/api/mcp/oauth/status") && url.includes("scope=team")) {
        teamCalls++;
        if (teamCalls === 1) return new Promise<Response>((resolve) => { resolveTeam = resolve; });
        return Response.json({ servers: [{ name: "notion", auth: "oauth", state: "needs_reconnect" }] });
      }
      if (url.includes("/api/mcp/oauth/status")) return Response.json({ servers: [{ name: "notion", auth: "oauth", state: "connected" }] });
      return connectionRoutes({
        connections: [{ kind: "oauth", id: "google", name: "google", personal: true, team: false }],
        mcp: { servers, canConfigureTeam: true },
        live: () => Response.json({ servers }),
      })(url, init);
    },
  });
  await waitFor(() => expect(root.textContent).toContain("Google"));
  expect(getByRole(root, "status").textContent).toBe("Loading MCP connections…");
  expect(root.textContent).not.toContain("No accounts connected");
  resolveTeam!(new Response(null, { status: 500 }));
  await waitFor(() => expect(getByRole(root, "alert").textContent).toContain("MCP connections unavailable: Failed to load MCP connection status"));
  expect(root.textContent).toContain("Google");
  fireEvent.click(getByRole(root, "button", { name: "Retry" }));
  await waitFor(() => expect(root.textContent).toContain("Notion"));
  expect(getByRole(root, "img", { name: "Whole team: needs reconnecting" })).toBeTruthy();
  dispose?.(); document.body.replaceChildren();

  let resolveEmpty: ((response: Response) => void) | undefined;
  const empty = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: true, user: { id: "alice" }, isExtensionEnabled: (id) => id === "mcp" },
    fetch: connectionRoutes({
      connections: [],
      teamStatus: () => new Promise<Response>((resolve) => { resolveEmpty = resolve; }),
      personalStatus: [],
    }),
  });
  await waitFor(() => expect(getByRole(empty.root, "status").textContent).toBe("Loading MCP connections…"));
  expect(empty.root.textContent).not.toContain("No accounts connected");
  resolveEmpty!(Response.json({ servers: [] }));
  await waitFor(() => expect(empty.root.textContent).toContain("No accounts connected to Pif"));
  expect(empty.root.textContent).toContain("When an extension needs an account, Pif asks you to connect it in Extensions.");
});

test("shows the System tag on system extensions, MCP servers, Scheduler and Webhooks for a superadmin", async () => {
  const catalog = [
    catalogEntry("audit", { displayName: "Audit trail" }),
    catalogEntry("plain", { displayName: "Plain" }),
    catalogEntry("webhooks", { displayName: "Webhooks" }),
  ];
  const servers = [
    { name: "atlas", title: "Atlas MCP", url: "https://atlas.test/mcp", type: "http", auth: "none", state: "connected", readOnly: true },
    { name: "birch", title: "Birch MCP", url: "https://birch.test/mcp", type: "http", auth: "none", state: "connected", readOnly: true },
  ];
  const top = { extensions: [], mcp: [], system: { extensions: ["audit", "scheduler", "webhooks"], mcp: ["https://atlas.test/mcp"] } };
  const { root } = mountConnectionsPanel({
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" }, isExtensionEnabled: (id) => ["mcp", "scheduler", "webhooks"].includes(id) },
    fetch: connectionRoutes({ catalog, mcp: { servers, canConfigureTeam: true }, top, live: () => Response.json({ servers }) }),
  });
  await waitFor(() => expect(root.textContent).toContain("Audit trail"));
  const rowFor = (text: string) => getAllByRole(root, "listitem").find((item) => item.textContent?.includes(text))!;
  expect(within(rowFor("Audit trail")).getByText("System")).toBeTruthy();
  expect(within(rowFor("Atlas MCP")).getByText("System")).toBeTruthy();
  expect(within(rowFor("Scheduler")).getByText("System")).toBeTruthy();
  expect(within(rowFor("Webhooks")).getByText("System")).toBeTruthy();
  expect(within(rowFor("Plain")).queryByText("System")).toBeNull();
  expect(within(rowFor("Birch MCP")).queryByText("System")).toBeNull();
});

test("shows Unreachable and Retry for an active MCP row and rechecks on Retry and OAuth return", async () => {
  const atlas = { name: "atlas", title: "Atlas MCP", url: "https://atlas.test/mcp", type: "http", auth: "none", state: "unreachable", description: "Local atlas", readOnly: false };
  let liveCalls = 0;
  let resolveFirst: ((response: Response) => void) | undefined;
  const { root } = mountConnectionsPanel({
    requester: { multiUser: false, ready: true, unknown: false, isExtensionEnabled: (id) => id === "mcp" },
    fetch: connectionRoutes({
      mcp: { servers: [atlas], canConfigureTeam: true },
      live: () => {
        liveCalls++;
        if (liveCalls === 1) return new Promise<Response>((resolve) => { resolveFirst = resolve; });
        return Response.json({ servers: [{ ...atlas, state: "connected" }] });
      },
    }),
  });
  await waitFor(() => expect(root.textContent).toContain("Atlas MCP"));
  expect(root.textContent).toContain("Local atlas");
  expect(queryByRole(root, "button", { name: "Retry atlas" })).toBeNull();
  resolveFirst!(Response.json({ servers: [{ ...atlas, state: "unreachable" }] }));
  await waitFor(() => expect(getByRole(root, "button", { name: "Retry atlas" })).toBeTruthy());
  expect(root.textContent).toContain("Unreachable");
  fireEvent.click(getByRole(root, "button", { name: "Retry atlas" }));
  await waitFor(() => expect(queryByRole(root, "button", { name: "Retry atlas" })).toBeNull());
  expect(root.textContent).toContain("Local atlas");
  expect(liveCalls).toBe(2);
  window.dispatchEvent(new MessageEvent("message", { data: { type: "mage-oauth", extension: "mcp" } }));
  await waitFor(() => expect(liveCalls).toBe(3));
  expect(root.textContent).toContain("Local atlas");
});

test("shows Failed to check status. with Retry when the MCP status check fails", async () => {
  const birch = { name: "birch", title: "Birch MCP", url: "https://birch.test/mcp", type: "http", auth: "none", state: "connected", description: "Local birch", readOnly: false };
  let liveCalls = 0;
  const { root } = mountConnectionsPanel({
    requester: { multiUser: false, ready: true, unknown: false, isExtensionEnabled: (id) => id === "mcp" },
    fetch: connectionRoutes({
      mcp: { servers: [birch], canConfigureTeam: true },
      live: () => {
        liveCalls++;
        if (liveCalls === 1) return new Response(null, { status: 500 });
        return Response.json({ servers: [{ ...birch, state: "connected" }] });
      },
    }),
  });
  await waitFor(() => expect(root.textContent).toContain("Failed to check status."));
  fireEvent.click(getByRole(root, "button", { name: "Retry birch" }));
  await waitFor(() => expect(liveCalls).toBe(2));
  await waitFor(() => expect(queryByRole(root, "button", { name: "Retry birch" })).toBeNull());
  expect(root.textContent).toContain("Local birch");
});

test("ignores a late connections answer from the previously selected agent", async () => {
  const [agentId, setAgentId] = createSignal("one");
  let resolveOld!: (response: Response) => void;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/api/agents/") && url.endsWith("/connections")) {
      if (url.includes("/agents/one/")) return new Promise<Response>((resolve) => { resolveOld = resolve; });
      return Response.json({ connections: [{ kind: "extension", id: "new", name: "New Agent Secret", personal: false, team: true }] });
    }
    return connectionRoutes()(url, init);
  });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(agentId, () => undefined, () => ({
      ...requester, ready: true, multiUser: true, user: { id: "alice" },
    }));
    return <ExtensionsPanel agentName="Pif" extensions={state} view={onConnections()} openPanel={() => undefined} />;
  }} /></MemoryRouter>, root);
  await waitFor(() => expect(resolveOld).toBeTypeOf("function"));
  setAgentId("two");
  await waitFor(() => expect(root.textContent).toContain("New Agent Secret"));
  resolveOld(Response.json({ connections: [{ kind: "extension", id: "old", name: "Old Agent Secret", personal: true, team: false }] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(root.textContent).toContain("New Agent Secret");
  expect(root.textContent).not.toContain("Old Agent Secret");
});

test("clears connections and ignores a late answer when the signed-in user changes", async () => {
  const [who, setWho] = createSignal<Requester>({
    ...requester, ready: true, multiUser: true, user: { id: "alice" },
  });
  let resolveAlice!: (response: Response) => void;
  let calls = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/api/agents/") && url.endsWith("/connections")) {
      calls++;
      if (calls === 1) return new Promise<Response>((resolve) => { resolveAlice = resolve; });
      return Response.json({ connections: [{ kind: "oauth", id: "google", name: "Bob Drive", personal: true, team: false }] });
    }
    return connectionRoutes()(url, init);
  });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(() => "scribe", () => undefined, who);
    return <ExtensionsPanel agentName="Pif" extensions={state} view={onConnections()} openPanel={() => undefined} />;
  }} /></MemoryRouter>, root);
  await waitFor(() => expect(resolveAlice).toBeTypeOf("function"));
  setWho({ ...who(), user: { id: "bob" } });
  await waitFor(() => expect(root.textContent).toContain("Bob Drive"));
  resolveAlice(Response.json({ connections: [{ kind: "oauth", id: "google", name: "Alice Drive", personal: true, team: false }] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(root.textContent).not.toContain("Alice Drive");
});

test("keeps the Extensions tab in step after a disconnect and the Connections tab after setup", async () => {
  let googleConnected = true;
  const catalog = () => [catalogEntry("googleDrive", {
    displayName: "Google Drive", oauth: { provider: "google", scopes: [] }, oauthConnected: googleConnected,
  })];
  const { root } = mountConnectionsPanel({
    tab: "connections",
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" } },
    fetch: (url, init) => {
      if (url.endsWith("/connections")) {
        return Response.json({ connections: googleConnected
          ? [{ kind: "oauth", id: "google", name: "google", personal: true, team: false }]
          : [] });
      }
      if (init?.method === "DELETE") { googleConnected = false; return Response.json({ ok: true }); }
      if (url.includes("/api/agents/") && url.endsWith("/extensions")) return Response.json({ extensions: catalog() });
      return connectionRoutes({ catalog: catalog() })(url, init);
    },
  });
  await waitFor(() => expect(root.textContent).toContain("Google"));
  fireEvent.click(getByRole(root, "button", { name: "Disconnect your own Google connection" }));
  await waitFor(() => expect(root.textContent).toContain("No accounts connected to Pif"));
  fireEvent.click(getByRole(root, "tab", { name: "Extensions" }));
  await waitFor(() => expect(root.textContent).toContain("Google Drive needs your account."));
  dispose?.(); document.body.replaceChildren();

  const atlas = catalogEntry("atlas", { displayName: "Atlas", enabled: false, configured: false });
  let afterSetup = false;
  const second = mountConnectionsPanel({
    tab: "extensions",
    requester: { multiUser: true, isSuperadmin: true, user: { id: "alice" } },
    fetch: (url, init) => {
      if (url.endsWith("/connections")) {
        return Response.json({ connections: afterSetup
          ? [{ kind: "oauth", id: "google", name: "google", personal: true, team: false }]
          : [] });
      }
      return connectionRoutes({ catalog: [atlas] })(url, init);
    },
  });
  fireEvent.click(await waitFor(() => getByRole(second.root, "button", { name: "Add Atlas" })));
  afterSetup = true;
  second.view.close();
  await waitFor(() => expect(getByRole(second.root, "tablist", { name: "Show" })).toBeTruthy());
  fireEvent.click(getByRole(second.root, "tab", { name: "Connections" }));
  await waitFor(() => expect(second.root.textContent).toContain("Google"));
});
