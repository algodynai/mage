// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { fireEvent, getByLabelText, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { mountExtensionsPanel } from "./ExtensionSettings.test-harness";
import { createExtensionsView, type ExtensionsView } from "./extensions-view";
import type { Requester } from "../../lib/requester";

const requester: Requester = {
  gateway: "studio", ready: true, unknown: false, multiUser: false,
  localClis: false, enableCronMonitoring: false, retry: () => undefined,
  isStaff: false, isSuperadmin: false, isExtensionEnabled: (id) => id === "mcp",
};
const cedar = { name: "cedar", type: "http", url: "https://cedar.example/mcp", auth: "none", state: "connected", readOnly: false };
const base = "/api/relay/gateways/studio/api/mcp";
let dispose: (() => void) | undefined;
let root: HTMLElement;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A gateway with one MCP server. Writes are recorded, and they change what later reads return. */
function mount(options: { server?: Record<string, unknown>; config?: Record<string, unknown>; editable?: boolean; who?: Requester; canEditLabels?: boolean; canConfigureTeam?: boolean; fail?: (path: string) => string | undefined; slowStatus?: boolean; failRead?: () => boolean; failList?: () => boolean } = {}, view?: ExtensionsView) {
  const writes: [string, unknown][] = [];
  const reads: string[] = [];
  const state = {
    server: { ...cedar, ...options.server } as Record<string, unknown>,
    config: options.config ?? { url: "https://cedar.example/mcp" } as Record<string, unknown>,
    removed: false,
  };
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://x");
    const path = url.pathname;
    if (init?.method === "POST") {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      writes.push([input, body]);
      const failure = options.fail?.(path);
      if (failure) return new Response(failure, { status: 500 });
      if (path.endsWith("/servers/config")) state.config = body.config;
      if (path.endsWith("/servers/label")) {
        state.server = { ...state.server, manualLabel: body, title: body.displayName || undefined };
        state.config = { ...state.config, displayName: body.displayName };
      }
      if (path.endsWith("/servers/remove")) state.removed = true;
      if (path.endsWith("/servers/shared")) state.server = { ...state.server, enabled: body.enabled };
      if (path.endsWith("/oauth/disconnect")) state.server = { ...state.server, teamState: "disconnected", state: "disconnected" };
      if (path.endsWith("/oauth/start")) return Response.json({ authorizationUrl: "https://provider.example/auth" });
      return Response.json({ server: state.server, ...configView() });
    }
    reads.push(input);
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.endsWith("/connections")) return Response.json({ connections: state.removed ? [] : [{ kind: "mcp", id: "cedar", name: "cedar", team: true, personal: false }] });
    if (path.endsWith("/servers/config")) return options.failRead?.() ? new Response("no", { status: 500 }) : Response.json(configView());
    // The status check never answers after the first write.
    if (options.slowStatus && writes.length && path.endsWith("/mcp/servers") && !url.searchParams.has("live")) return new Promise<Response>(() => undefined);
    if (path.endsWith("/mcp/servers") && url.searchParams.has("live") && options.failList?.()) return new Response("no", { status: 500 });
    if (path.endsWith("/mcp/servers")) return Response.json({
      servers: state.removed ? [] : [state.server], canConfigureTeam: options.canConfigureTeam ?? true, canEditLabels: options.canEditLabels ?? true,
    });
    if (path.endsWith("/oauth/status")) return Response.json({ servers: [{ name: "cedar", auth: state.server.auth, state: state.server.teamState }] });
    return Response.json({ extensions: [] });
  });
  function configView() {
    return { name: "cedar", type: state.server.type, editable: options.editable ?? true, config: state.config, oauthRedirectUri: "https://mage.example/cb" };
  }
  root = document.createElement("div");
  document.body.append(root);
  dispose = mountExtensionsPanel(root, options.who ?? requester, "pif", view);
  return { writes, reads, state };
}
const find = <T,>(read: () => T) => waitFor(read);
const openRow = async () => fireEvent.click(await find(() => getByRole(root, "button", { name: "Configure Cedar" })));
const heading = () => getByRole(root, "heading", { name: "Cedar" });
const backButton = (name = "Extensions") => getByRole(root.querySelector("header")!, "button", { name });

test("an MCP row in both tabs opens its settings in place, and Back returns to the row", async () => {
  mount({ server: { auth: "oauth", teamState: "connected" } });
  await openRow();
  await find(heading);
  expect(root.textContent).toContain("https://cedar.example/mcp");
  fireEvent.click(backButton());
  await waitFor(() => expect(document.activeElement).toBe(getByRole(root, "button", { name: "Configure Cedar" })));
  fireEvent.click(getByRole(root, "tab", { name: "Connections" }));
  await openRow();
  await find(heading);
  fireEvent.keyDown(heading(), { key: "Escape" });
  expect(getByRole(root, "tab", { name: "Connections" }).getAttribute("aria-selected")).toBe("true");
  expect(queryByRole(root, "heading", { name: "Cedar" })).toBeNull();
});

const oauth = { auth: "oauth", teamState: "connected", teamAccount: "lea@example.test" };
const oauthConfig = { url: "https://cedar.example/mcp", oauth: { clientId: "old-id", clientSecret: "••••••" } };
const field = (label: string) => getByLabelText(root, label, { selector: "input, textarea" }) as HTMLInputElement;
const button = (name: string | RegExp) => getByRole(root, "button", { name });
const type = (label: string, value: string) => fireEvent.input(field(label), { target: { value } });
const openSettings = async (options: Parameters<typeof mount>[0] = {}) => {
  const api = mount(options);
  await openRow();
  await find(heading);
  return api;
};
const configUrl = `${base}/servers/config?agent=pif&server=cedar`;
const labelUrl = `${base}/servers/label?agent=pif&server=cedar`;

test("one Save writes the client ID and the name in order, and a later write keeps the new name", async () => {
  const { writes, reads } = await openSettings({ server: oauth, config: oauthConfig });
  fireEvent.click(await find(() => button("OAuth app")));
  type("Client ID", "new-id");
  fireEvent.click(button("OAuth app"));
  fireEvent.click(button("Name and description"));
  type("Name", "Cedar");
  type("Description", "Trees");
  const before = reads.filter((path) => path === configUrl).length;
  fireEvent.click(button("Save"));
  await find(() => expect(root.querySelector(".ext-settings-saved")!.textContent).toBe("Saved"));
  expect(writes).toEqual([
    [configUrl, { config: { url: "https://cedar.example/mcp", oauth: { clientId: "new-id", clientSecret: "••••••" } } }],
    [labelUrl, { displayName: "Cedar", description: "Trees" }],
  ]);
  expect(reads.filter((path) => path === configUrl).length).toBeGreaterThanOrEqual(before + 2);
  fireEvent.click(button("OAuth app"));
  type("Client ID", "third-id");
  fireEvent.click(button("Save"));
  await find(() => expect(writes).toHaveLength(3));
  expect(writes[2]![1]).toEqual({ config: expect.objectContaining({ displayName: "Cedar" }) });
});

test("a failed entry write sends no label and keeps all edits", async () => {
  const { writes } = await openSettings({ config: { url: "a" }, fail: (path) => path.endsWith("/config") ? "Bad entry" : undefined });
  await find(() => field("Configuration"));
  type("Configuration", '{"url":"b"}');
  fireEvent.click(button("Name and description"));
  type("Name", "New");
  fireEvent.click(button("Save"));
  await find(() => expect(root.textContent).toContain("Bad entry"));
  expect(writes).toHaveLength(1);
  expect([field("Configuration").value, field("Name").value]).toEqual(['{"url":"b"}', "New"]);
});

test("a failed label write keeps only the label edits", async () => {
  const { writes } = await openSettings({ config: { url: "a" }, fail: (path) => path.endsWith("/label") ? "Bad name" : undefined });
  await find(() => field("Configuration"));
  type("Configuration", '{"url":"b"}');
  fireEvent.click(button("Name and description"));
  type("Name", "New");
  fireEvent.click(button("Save"));
  await find(() => expect(root.textContent).toContain("Bad name"));
  expect(JSON.parse(field("Configuration").value)).toEqual({ url: "b" });
  expect(field("Name").value).toBe("New");
  fireEvent.click(button("Save"));
  await find(() => expect(writes).toHaveLength(3));
  expect(writes.map(([url]) => url)).toEqual([configUrl, labelUrl, labelUrl]);
  await find(() => expect(button("Discard").hasAttribute("disabled")).toBe(false));
  fireEvent.click(button("Discard"));
  expect([field("Name").value, JSON.parse(field("Configuration").value)]).toEqual(["", { url: "b" }]);
});

test.each(["{", "[1]"])("JSON %s shows an error and sends nothing", async (text) => {
  const { writes } = await openSettings();
  await find(() => field("Configuration"));
  type("Configuration", text);
  fireEvent.click(button("Save"));
  expect(getByRole(root, "alert").textContent).toMatch(/Invalid JSON|Config must be a JSON object/);
  expect(writes).toEqual([]);
});

test.each<[string, string | undefined, unknown]>([
  ["unchanged", undefined, { clientId: "new-id", clientSecret: "••••••" }],
  ["typed over", "••••••s3cret", { clientId: "new-id", clientSecret: "s3cret" }],
  ["emptied", "", { clientId: "new-id" }],
])("a client secret that is %s", async (_case, value, expected) => {
  const { writes } = await openSettings({ server: oauth, config: oauthConfig });
  fireEvent.click(await find(() => button("OAuth app")));
  type("Client ID", "new-id");
  if (value !== undefined) type("Client secret", value);
  fireEvent.click(button("Save"));
  await find(() => expect(writes).toEqual([[configUrl, { config: { url: "https://cedar.example/mcp", oauth: expected } }]]));
});

test("an edit survives a window focus and asks before Back", async () => {
  await openSettings();
  await find(() => field("Configuration"));
  type("Configuration", '{"url":"mine"}');
  fireEvent.focus(window);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(field("Configuration").value).toBe('{"url":"mine"}');
  fireEvent.click(backButton());
  expect(getByRole(document.body, "alertdialog", { name: "Discard unsaved changes?" })).toBeTruthy();
});

test("Remove asks, keeps a failure in the dialog, and returns to a list without the server", async () => {
  let fail = true;
  const { writes } = await openSettings({ fail: (path) => path.endsWith("/remove") && fail ? "no" : undefined });
  await find(() => field("Configuration"));
  type("Configuration", '{"url":"mine"}');
  const ask = async () => {
    fireEvent.click(button("More for Cedar"));
    fireEvent.click(getByRole(root, "menuitem", { name: "Remove from Pif…" }));
    return within(await find(() => getByRole(document.body, "alertdialog", { name: "Remove Cedar from Pif?" })));
  };
  const dialog = await ask();
  expect(getByRole(document.body, "alertdialog").textContent).toContain("This deletes the extension from this agent.");
  fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
  await find(() => expect(dialog.getByRole("alert").textContent).toContain("Failed to remove MCP server."));
  fail = false;
  fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
  await find(() => getByRole(root, "tab", { name: "Extensions" }));
  await find(() => expect(queryByRole(root, "button", { name: "Configure Cedar" })).toBeNull());
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
  expect(writes).toHaveLength(2);
});

test("a shared OAuth server with no account switches off and on from its settings", async () => {
  const view = createExtensionsView();
  const { writes } = mount({ server: { auth: "oauth", shared: true, enabled: true, teamState: "disconnected", state: "disconnected" } }, view);
  await find(() => button("Connect"));
  view.open("cedar", { kind: "mcp" });
  const toggle = () => getByRole(root, "switch", { name: "Cedar" });
  await find(toggle);
  expect(root.textContent).toContain("No account connected");
  fireEvent.click(toggle());
  await find(() => expect(root.textContent).toContain("Enable it to use its tools in this agent."));
  expect(queryByRole(root, "button", { name: "Connect Cedar" })).toBeNull();
  await find(() => expect(toggle().hasAttribute("disabled")).toBe(false));
  fireEvent.click(toggle());
  await find(() => button("Connect Cedar"));
  expect(writes.map(([, body]) => body)).toEqual([{ enabled: false }, { enabled: true }]);
});

test("Connect opens a popup through the relay, does not navigate, and can be cancelled", async () => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  const view = createExtensionsView();
  const { writes } = mount({ server: { auth: "oauth", teamState: "disconnected" } }, view);
  await find(() => button("Connect"));
  const here = window.location.href;
  view.open("cedar", { kind: "mcp" });
  fireEvent.click(await find(() => button("Connect Cedar")));
  await find(() => expect(writes).toEqual([["/api/relay/oauth/start", expect.objectContaining({ gateway: "studio", kind: "mcp", server: "cedar" })]]));
  expect(window.location.href).toBe(here);
  expect(root.textContent).toContain("Finish the sign-in in the new window.");
  fireEvent.click(button("Cancel"));
  expect(popup.close).toHaveBeenCalled();
});

test("Disconnect removes the account without leaving the panel", async () => {
  const { writes } = await openSettings({ server: oauth });
  expect(root.textContent).toContain("lea@example.test");
  fireEvent.click(button("Disconnect"));
  await find(() => expect(root.textContent).toContain("No account connected"));
  expect(writes[0]![0]).toBe(`${base}/oauth/disconnect?agent=pif&server=cedar&scope=team`);
});

test("an unreachable server shows Retry until it answers", async () => {
  const { state } = await openSettings({ server: { state: "unreachable" } });
  await find(() => expect(root.textContent).toContain("Unreachable"));
  state.server = { ...state.server, state: "connected" };
  fireEvent.click(button("Retry"));
  await find(() => expect(root.textContent).not.toContain("Unreachable"));
});

test("a local server is read-only and has no footer until Name and description is open", async () => {
  await openSettings({ server: { type: "stdio", auth: "stdio", url: undefined }, config: { command: "x" }, editable: false });
  await find(() => expect(field("Configuration").readOnly).toBe(true));
  expect(root.textContent).toContain("Local servers are read-only here. Edit mcp.json to change them.");
  expect(queryByRole(root, "button", { name: "Save" })).toBeNull();
  fireEvent.click(button("Name and description"));
  expect(button("Save").hasAttribute("disabled")).toBe(true);
});

test("a member without team rights gets no menu, no OAuth app and a read-only config", async () => {
  await openSettings({ canConfigureTeam: false, canEditLabels: false, editable: false,
    who: { ...requester, multiUser: true, user: { id: "lea" } as Requester["user"] } });
  await find(() => expect(field("Configuration").readOnly).toBe(true));
  expect(queryByRole(root, "button", { name: "More for Cedar" })).toBeNull();
  expect(queryByRole(root, "button", { name: "OAuth app" })).toBeNull();
});

test("a name saved during a slow status check is not sent back as the old name", async () => {
  const { writes } = await openSettings({ server: { manualLabel: { displayName: "Cedar" }, title: "Cedar" }, slowStatus: true });
  fireEvent.click(await find(() => button("Name and description")));
  type("Description", "Trees");
  fireEvent.click(button("Save"));
  await find(() => expect(root.querySelector(".ext-settings-saved")!.textContent).toBe("Saved"));
  expect(field("Description").value).toBe("Trees");
  type("Description", "Pines");
  fireEvent.click(button("Save"));
  await find(() => expect(writes).toHaveLength(2));
  expect(writes[1]![1]).toEqual({ displayName: "Cedar", description: "Pines" });
});

test("a failed config read blocks the next entry write until a retry reads it", async () => {
  let broken = false;
  const { writes } = await openSettings({ config: { url: "a" }, fail: (path) => { if (path.endsWith("/label")) broken = true; return undefined; }, failRead: () => broken });
  await find(() => field("Configuration"));
  fireEvent.click(button("Name and description"));
  type("Name", "Cedar");
  fireEvent.click(button("Save"));
  await find(() => expect(root.textContent).toContain("Failed to load config."));
  await find(() => button("Save"));
  expect(field("Configuration").readOnly).toBe(true);
  broken = false;
  fireEvent.click(button("Try again"));
  await find(() => expect(field("Configuration").readOnly).toBe(false));
  expect(JSON.parse(field("Configuration").value)).toEqual({ url: "a", displayName: "Cedar" });
  expect(writes).toHaveLength(1);
});

test("a name stays saved when the server cannot be read again", async () => {
  let broken = false;
  const { writes } = await openSettings({ fail: (path) => { if (path.endsWith("/label")) broken = true; return undefined; }, slowStatus: true, failList: () => broken });
  fireEvent.click(await find(() => button("Name and description")));
  type("Name", "Oak");
  fireEvent.click(button("Save"));
  await find(() => expect(root.querySelector(".ext-settings-saved")!.textContent).toBe("Saved"));
  type("Description", "Trees");
  fireEvent.click(button("Save"));
  await find(() => expect(writes).toHaveLength(2));
  expect(writes[1]![1]).toEqual({ displayName: "Oak", description: "Trees" });
});

test("an account that needs reconnecting offers Disconnect and a popup Reconnect", async () => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  const view = createExtensionsView();
  const { writes } = mount({ server: { auth: "oauth", teamState: "needs_reconnect", teamAccount: "lea@example.test" } }, view);
  await find(() => button("Reconnect"));
  view.open("cedar", { kind: "mcp" });
  await find(heading);
  expect(root.textContent).toContain("lea@example.test");
  expect(root.textContent).toContain("Needs reconnecting");
  expect(button("Disconnect")).toBeTruthy();
  fireEvent.click(button("Reconnect"));
  await find(() => expect(popup.location.href).toBe("https://provider.example/auth"));
  expect(writes.map(([url]) => url)).toEqual(["/api/relay/oauth/start"]);
});
