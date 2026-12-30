// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { fireEvent, getByRole, getByText, queryByRole, queryByText, waitFor } from "@testing-library/dom";
import { mountExtensionsPanel } from "./ExtensionSettings.test-harness";
import { createExtensionsView } from "./extensions-view";
import { OAUTH_POLL_INTERVAL_MS } from "../../lib/oauth-popup-flow";
import type { Requester } from "../../lib/requester";

const requester: Requester = {
  gateway: undefined, ready: true, unknown: false, multiUser: false,
  localClis: false, enableCronMonitoring: false, retry: () => undefined,
  isStaff: false, isSuperadmin: false, isExtensionEnabled: (id) => id === "mcp",
};
const url = "https://cedar.example/mcp";
const server = { name: "cedar", title: "Cedar", url, auth: "none", type: "http", state: "connected" };
let dispose: (() => void) | undefined;
let root: HTMLElement;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Answer = () => Response | Promise<Response>;
/** A gateway with no MCP server. `add` answers the add request. `added` puts the server in the list. */
function mount(options: { who?: Requester; add?: (gateway: { added: () => void }) => Response | Promise<Response>; readList?: Answer; signedIn?: () => boolean; failedSignIn?: () => string | undefined; failedAttempts?: () => unknown[]; pendingRow?: boolean; statusDown?: () => boolean } = {}) {
  const who = options.who ?? requester;
  const posts: [string, unknown][] = [];
  const reads: string[] = [];
  let added = false;
  let failedAt: string | undefined;
  const gateway = { added: () => { added = true; } };
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const path = new URL(input, "http://x").pathname;
    if (init?.method === "POST") {
      posts.push([input, JSON.parse(String(init.body))]);
      if (options.add) return options.add(gateway);
      added = true;
      return Response.json({ server });
    }
    reads.push(input);
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.endsWith("/mcp/oauth/status")) {
      if (options.statusDown?.()) return new Response("down", { status: 500 });
      const kind = options.failedSignIn?.();
      failedAt = kind ? "2" : failedAt;
      const pending = options.pendingRow && added ? [{ name: "cedar", url, state: "disconnected" }] : [];
      return Response.json({ servers: options.signedIn?.() ? [{ name: "cedar", url, state: "connected" }] : pending, failedAttempts: options.failedAttempts?.() ?? (kind ? [{ url, kind, at: failedAt }] : []) });
    }
    if (path.endsWith("/mcp/servers")) return options.readList?.() ?? Response.json({ servers: added ? [server] : [], canConfigureTeam: true });
    if (path.endsWith("/connections")) return Response.json({ connections: [] });
    return Response.json({ extensions: [] });
  });
  root = document.createElement("div");
  document.body.append(root);
  const view = createExtensionsView();
  dispose = mountExtensionsPanel(root, who, who.gateway ? "pif@studio" : "pif", view);
  return { posts, reads, view, gateway, listReads: () => reads.filter((path) => path.includes("/mcp/servers?")).length };
}

const button = (name: string | RegExp) => getByRole(root, "button", { name });
const field = (name: string | RegExp = "MCP server URL") => getByRole(root, "textbox", { name }) as HTMLInputElement;
const type = (element: HTMLElement, value: string) => fireEvent.input(element, { target: { value } });
const openAdd = async () => fireEvent.click(await waitFor(() => button("Add custom extension")));
const back = () => fireEvent.click(getByRole(root.querySelector("header")!, "button", { name: "Extensions" }));
const submitUrl = (value = url) => { type(field(), value); fireEvent.click(button("Add and connect")); };

test("the add view opens in the panel with the URL field focused, and Back returns to its button", async () => {
  mount();
  await openAdd();
  getByRole(root, "heading", { name: "Add custom extension" });
  getByText(root, "Connect Pif to an MCP server.");
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(queryByRole(document.body, "dialog")).toBeNull();
  expect(queryByRole(root, "radiogroup", { name: "Who connects" })).toBeNull();
  back();
  await waitFor(() => expect(document.activeElement).toBe(button("Add custom extension")));
});

test("a URL that is not HTTP shows its error under the field and sends nothing", async () => {
  const { posts } = mount();
  await openAdd();
  for (const value of ["nope", ""]) {
    submitUrl(value);
    expect(getByRole(root, "alert").textContent).toBe("Enter an HTTP or HTTPS server URL.");
    expect(field().getAttribute("aria-invalid")).toBe("true");
  }
  expect(posts).toEqual([]);
  type(field(), "nope");
  back();
  fireEvent.click(getByRole(document.body, "button", { name: "Discard" }));
  await openAdd();
  expect(queryByRole(root, "alert")).toBeNull();
  expect(field().value).toBe("");
});

test.each([undefined, "studio"])("a server without sign-in is added on gateway %s and shows in the list", async (host) => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  const { posts } = mount({ who: { ...requester, gateway: host } });
  await openAdd();
  submitUrl();
  await waitFor(() => expect(getByText(document.body, "Added Cedar.")).toBeTruthy());
  await waitFor(() => expect(button("Configure Cedar")).toBeTruthy());
  expect(queryByRole(root, "heading", { name: "Add custom extension" })).toBeNull();
  expect(posts).toEqual([[host ? "/api/relay/gateways/studio/api/mcp/servers?agent=pif%40studio" : "/api/mcp/servers?agent=pif", { url, credentialScope: "team" }]]);
});

test("a normal sign-in returns to the list at once, waits under it, and Cancel ends it", async () => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  mount({ add: (gateway) => { gateway.added(); return Response.json({ server: { ...server, auth: "oauth" }, authorizationUrl: "https://accounts.example/x" }); } });
  await openAdd();
  submitUrl();
  await waitFor(() => expect(popup.location.href).toBe("https://accounts.example/x"));
  getByRole(root, "heading", { name: "On for Pif" });
  getByText(root, "Finish the sign-in in the new window.");
  fireEvent.click(button("Cancel"));
  expect(popup.close).toHaveBeenCalled();
  expect(queryByRole(root, "button", { name: "Cancel" })).toBeNull();
});

test("a sign-in that fails after the add ends the wait, but an older failure does not", async () => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  let failedAt = 1;
  mount({
    add: (gateway) => { gateway.added(); return Response.json({ server: { ...server, auth: "oauth" }, authorizationUrl: "https://accounts.example/x" }); },
    signedIn: () => false,
    failedAttempts: () => [{ url, kind: "other", at: failedAt }],
    pendingRow: true,
  });
  await openAdd();
  submitUrl();
  await waitFor(() => expect(popup.location.href).toBe("https://accounts.example/x"));
  await new Promise((resolve) => setTimeout(resolve, OAUTH_POLL_INTERVAL_MS + 200));
  getByText(root, "Finish the sign-in in the new window.");
  expect(queryByText(root, "Sign-in failed. Try again.")).toBeNull();
  failedAt = 2;
  await waitFor(() => getByText(root, "Sign-in failed. Try again."), { timeout: OAUTH_POLL_INTERVAL_MS * 2 });
  expect(queryByRole(root, "button", { name: "Cancel" })).toBeNull();
}, 15_000);

test("when the status read before the add fails, a later sign-in failure still ends the wait", async () => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  let failedAt = 1;
  let down = false;
  mount({
    add: (gateway) => { gateway.added(); return Response.json({ server: { ...server, auth: "oauth" }, authorizationUrl: "https://accounts.example/x" }); },
    statusDown: () => { const fail = down; down = false; return fail; },
    failedAttempts: () => [{ url, kind: "other", at: failedAt }],
    pendingRow: true,
  });
  await openAdd();
  // The next status read is the one that the sign-in does before the add.
  down = true;
  submitUrl();
  await waitFor(() => expect(popup.location.href).toBe("https://accounts.example/x"));
  await new Promise((resolve) => setTimeout(resolve, OAUTH_POLL_INTERVAL_MS + 200));
  expect(queryByText(root, "Sign-in failed. Try again.")).toBeNull();
  failedAt = 2;
  await waitFor(() => getByText(root, "Sign-in failed. Try again."), { timeout: OAUTH_POLL_INTERVAL_MS * 2 });
}, 15_000);

const slack = { name: "cedar", displayName: "Slack", redirectUri: "http://localhost:3000/api/mcp/oauth/callback" };
const needsApp = () => Response.json({ error: "oauth_client_required", ...slack }, { status: 422 });
const popupStub = () => {
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  return popup;
};
const openStep = async () => {
  await openAdd();
  submitUrl();
  await waitFor(() => getByRole(root, "heading", { name: "Slack needs its own OAuth app" }));
};
const secret = () => root.querySelector<HTMLInputElement>('input[type="password"]')!;
const fillApp = () => { type(field("Client ID"), "abc"); type(secret(), "s3cret"); };
const save = async () => {
  await waitFor(() => expect(button("Save and connect").hasAttribute("disabled")).toBe(false));
  fireEvent.click(button("Save and connect"));
};
/** Sends the app and waits until the provider window is open. */
const signIn = async (popup: { location: { href: string } }) => {
  await save();
  await waitFor(() => expect(popup.location.href).not.toBe(""));
};
/** An OAuth app add: the first request is refused, the request with the app is accepted. */
const appGateway = () => {
  let calls = 0;
  return () => (++calls === 1 ? needsApp() : Response.json({ server: { ...server, auth: "oauth" }, authorizationUrl: "https://accounts.example/x" }));
};

test("the OAuth app step signs in while it stays open, and then returns to the list", async () => {
  const popup = popupStub();
  let signed = false;
  const { posts, gateway } = mount({ add: appGateway(), signedIn: () => signed });
  await openStep();
  await waitFor(() => expect(button("Save and connect").closest("form")!.textContent).not.toContain("Finish the sign-in"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.activeElement).toBe(getByRole(root, "heading", { name: "Slack needs its own OAuth app" }));
  getByText(root, /register one by itself. Create one in Slack/);
  expect(field("Redirect URL").value).toBe("http://localhost:3000/api/mcp/oauth/callback");
  expect(button("Save and connect").hasAttribute("disabled")).toBe(true);
  fillApp();
  await save();
  await waitFor(() => expect(popup.location.href).toBe("https://accounts.example/x"));
  expect(posts[1]?.[1]).toEqual({ url, credentialScope: "team", oauth: { clientId: "abc", clientSecret: "s3cret" } });
  getByText(root, "Finish the sign-in in the new window.");
  expect(field("Client ID").disabled).toBe(true);
  expect(secret().disabled).toBe(true);
  expect(button("Change").hasAttribute("disabled")).toBe(true);
  expect(queryByRole(root, "button", { name: "Save and connect" })).toBeNull();
  signed = true;
  gateway.added();
  await waitFor(() => expect(getByText(document.body, "Added Slack.")).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(button("Configure Cedar")).toBeTruthy());
});

test("Cancel and Change keep the typed values, and no question comes while the sign-in waits", async () => {
  const popup = popupStub();
  const { listReads, gateway } = mount({ add: appGateway() });
  await openStep();
  fillApp();
  await signIn(popup);
  const before = listReads();
  // The gateway adds the server while the user cancels.
  gateway.added();
  fireEvent.click(button("Cancel"));
  await waitFor(() => expect(button("Save and connect").hasAttribute("disabled")).toBe(false));
  expect(listReads()).toBeGreaterThan(before);
  expect(field("Client ID").value).toBe("abc");
  fireEvent.click(button("Change"));
  expect(field().value).toBe(url);
  back();
  fireEvent.click(getByRole(document.body, "button", { name: "Keep editing" }));
  await waitFor(() => expect(queryByRole(document.body, "button", { name: "Keep editing" })).toBeNull());
  expect(field().value).toBe(url);
  back();
  fireEvent.click(getByRole(document.body, "button", { name: "Discard" }));
  await waitFor(() => expect(button("Configure Cedar")).toBeTruthy());
});

test("Back while the sign-in waits asks nothing and ends it", async () => {
  const popup = popupStub();
  mount({ add: appGateway() });
  await openStep();
  fillApp();
  await signIn(popup);
  back();
  expect(queryByRole(document.body, "button", { name: "Discard" })).toBeNull();
  expect(popup.close).toHaveBeenCalled();
  await waitFor(() => expect(button("Add custom extension")).toBeTruthy());
  expect(queryByRole(root, "status")).toBeNull();
});

test("a refused client ID shows under its field and takes the focus", async () => {
  popupStub();
  const signIn: { failed?: string } = {};
  mount({ add: appGateway(), failedSignIn: () => signIn.failed });
  await openStep();
  fillApp();
  await save();
  await waitFor(() => getByText(root, "Finish the sign-in in the new window."));
  signIn.failed = "client";
  await waitFor(() => expect(getByRole(root, "alert").textContent).toContain("Slack doesn't recognise this client ID"), { timeout: 4000 });
  await waitFor(() => expect(document.activeElement).toBe(field("Client ID")));
});

test("a failed add shows under the field, and a duplicate URL is a warning toast", async () => {
  popupStub();
  let fail = true;
  const { posts } = mount({ add: (gateway) => {
    if (fail) return Response.json({ error: "The server did not answer." }, { status: 502 });
    gateway.added();
    return Response.json({ server });
  } });
  await openAdd();
  submitUrl();
  await waitFor(() => expect(getByRole(root, "alert").textContent).toContain("The server did not answer."));
  fail = false;
  await waitFor(() => expect(button("Add and connect").hasAttribute("disabled")).toBe(false));
  submitUrl();
  await waitFor(() => getByRole(root, "button", { name: "Configure Cedar" }));
  await openAdd();
  submitUrl();
  await waitFor(() => getByText(document.body, "This MCP server has already been added."));
  expect(posts).toHaveLength(2);
});

test.each(["Back", "a closed panel"])("an add that answers after %s reads the list again, so the server shows", async (way) => {
  popupStub();
  let answer: (() => void) | undefined;
  const state = mount({ add: (gateway) => new Promise<Response>((resolve) => { answer = () => { gateway.added(); resolve(Response.json({ server })); }; }) });
  await openAdd();
  submitUrl();
  expect(button("Adding…").hasAttribute("disabled")).toBe(true);
  await waitFor(() => expect(answer).toBeTypeOf("function"));
  if (way === "Back") back();
  else fireEvent.click(button("Close panel"));
  expect(queryByRole(document.body, "button", { name: "Discard" })).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const before = state.listReads();
  answer!();
  await waitFor(() => expect(state.listReads()).toBeGreaterThan(before));
  if (way === "Back") await waitFor(() => expect(button("Configure Cedar")).toBeTruthy());
});

test("a list read that fails after Cancel offers Read list, which frees the button", async () => {
  const popup = popupStub();
  let broken = false;
  mount({ add: appGateway(), readList: () => broken ? new Response("no", { status: 500 }) : Response.json({ servers: [], canConfigureTeam: true }) });
  await openStep();
  fillApp();
  await signIn(popup);
  broken = true;
  fireEvent.click(button("Cancel"));
  await waitFor(() => button("Read list"));
  expect(button("Save and connect").hasAttribute("disabled")).toBe(true);
  broken = false;
  await waitFor(() => expect(button("Read list").hasAttribute("disabled")).toBe(false));
  fireEvent.click(button("Read list"));
  await waitFor(() => expect(button("Save and connect").hasAttribute("disabled")).toBe(false));
});

test("a list read that runs is no add, so Back still asks about typed values", async () => {
  const popup = popupStub();
  const read: { hangs?: boolean } = {};
  mount({ add: appGateway(), readList: () => read.hangs ? new Promise<Response>(() => undefined) : Response.json({ servers: [], canConfigureTeam: true }) });
  await openStep();
  fillApp();
  await signIn(popup);
  read.hangs = true;
  fireEvent.click(button("Cancel"));
  back();
  getByRole(document.body, "button", { name: "Keep editing" });
});

test("Back during the list read after Cancel leaves no Read list on the next open", async () => {
  const popup = popupStub();
  const answers: (() => void)[] = [];
  const read: { held?: boolean } = {};
  const list = () => Response.json({ servers: [], canConfigureTeam: true });
  mount({ add: appGateway(), readList: () => read.held ? new Promise<Response>((resolve) => answers.push(() => resolve(list()))) : list() });
  await openStep();
  fillApp();
  await signIn(popup);
  read.held = true;
  fireEvent.click(button("Cancel"));
  back();
  fireEvent.click(getByRole(document.body, "button", { name: "Discard" }));
  await waitFor(() => expect(answers.length).toBeGreaterThan(1));
  read.held = false;
  for (const answer of answers) answer();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await openAdd();
  expect(queryByRole(root, "button", { name: "Read list" })).toBeNull();
  expect(button("Add and connect").hasAttribute("disabled")).toBe(false);
});

test("a write while the list is read after Back leaves no failed read behind", async () => {
  const shared = { name: "cedar", title: "Cedar", shared: true, enabled: false, auth: "none", type: "http" };
  const read: { held?: boolean; answer?: () => void } = {};
  const list = () => Response.json({ servers: [shared], canConfigureTeam: true });
  const { posts } = mount({
    add: () => Response.json({ server: { ...shared, enabled: true } }),
    readList: () => read.held ? new Promise<Response>((resolve) => { read.answer = () => resolve(list()); }) : list(),
  });
  await openAdd();
  read.held = true;
  back();
  await waitFor(() => expect(read.answer).toBeTypeOf("function"));
  read.held = false;
  const answer = read.answer!;
  fireEvent.click(button("Add Cedar"));
  answer();
  await waitFor(() => expect(posts).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await waitFor(() => expect(getByRole(root, "switch", { name: "Cedar" }).getAttribute("aria-checked")).toBe("true"));
});

test("multi-user chooses who connects", async () => {
  popupStub();
  const who: Requester = { ...requester, multiUser: true, user: { id: "ada" } };
  const { posts } = mount({ who });
  await openAdd();
  expect(getByRole(root, "radio", { name: "Just me" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(getByRole(root, "radio", { name: "Whole team" }));
  submitUrl();
  await waitFor(() => expect(posts[0]?.[1]).toEqual({ url, credentialScope: "team" }));
});

test.each([
  [{}, true], [{ multiUser: true }, false], [{ multiUser: true, isSuperadmin: true }, true],
] as const)("Browse the catalog shows for %o: %s", async (who, shown) => {
  mount({ who: { ...requester, ...who } });
  await waitFor(() => button("Add custom extension"));
  expect(!!queryByRole(root, "button", { name: "Browse the catalog" })).toBe(shown);
});

test("an install from the catalog of a linked gateway shows under Add to the agent after Back", async () => {
  const who = { ...requester, gateway: "studio" };
  const entry = { id: "atlas", name: "Atlas", tagline: "Search the catalog", state: "available", version: "1.0.0", usedByAgents: 0 };
  let installed = false;
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const path = new URL(input, "http://x").pathname;
    if (init?.method && init.method !== "GET") {
      writes.push(path);
      installed = true;
      return Response.json({ entry: { ...entry, state: "installed", installedVersion: "1.0.0" } });
    }
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.endsWith("/mcp/servers")) return Response.json({ servers: [], canConfigureTeam: true });
    if (path.includes("catalog")) return Response.json({ entries: [installed ? { ...entry, state: "installed", installedVersion: "1.0.0" } : entry], stale: false });
    if (path.endsWith("/extensions")) return Response.json({ extensions: installed ? [{ id: "atlas", displayName: "Atlas", enabled: false, configured: true, tier: "toggle-only" }] : [] });
    return Response.json({ connections: [] });
  });
  root = document.createElement("div");
  document.body.append(root);
  dispose = mountExtensionsPanel(root, who, "pif@studio");
  fireEvent.click(await waitFor(() => button("Browse the catalog")));
  getByRole(root, "heading", { name: "Catalog" });
  getByText(root, "Installed extensions are available to every agent. Add them to Pif from the list.");
  fireEvent.click(await waitFor(() => button("Install")));
  await waitFor(() => expect(writes.join()).toContain("/api/relay/gateways/studio/"));
  await waitFor(() => expect(queryByRole(root, "button", { name: "Install" })).toBeNull());
  back();
  await waitFor(() => expect(button("Add Atlas")).toBeTruthy());
  await waitFor(() => expect(document.activeElement).toBe(button("Browse the catalog")));
});

// What an MCP extension before 0.3.0 answers for a server without dynamic client registration.
const oldAnswer = () => new Response("OAuth server does not support dynamic client registration; set oauth.clientId (and oauth.clientSecret if the provider requires one) on this server in mcp.json", { status: 400 });

test.each([
  { host: undefined, superadmin: false, multiUser: false, where: "this gateway", link: true },
  { host: "studio", superadmin: true, multiUser: true, where: "studio", link: true },
  { host: undefined, superadmin: false, multiUser: true, where: "this gateway", link: false },
  { host: "studio", superadmin: false, multiUser: true, where: "studio", link: false },
])("an old MCP extension on $where asks for an update, with a catalog link: $link", async ({ host, superadmin, multiUser, where, link }) => {
  popupStub();
  mount({ who: { ...requester, gateway: host, multiUser, isSuperadmin: superadmin, user: multiUser ? { id: "ada" } : undefined }, add: oldAnswer });
  await openAdd();
  submitUrl();
  const alert = await waitFor(() => getByRole(root, "alert"));
  getByText(alert, `Update the MCP extension on ${where}`);
  getByText(alert, `This server needs a client ID, and the MCP extension on ${where} is too old to ask for one. Version 0.3.0 or later is needed.`);
  expect(root.textContent).not.toContain("mcp.json");
  expect(field().value).toBe(url);
  expect(field().getAttribute("aria-invalid")).toBe("false");
  await waitFor(() => expect(button("Add and connect").hasAttribute("disabled")).toBe(false));
  if (!link) {
    getByText(alert, `Ask an admin of ${where} to update it.`);
    expect(queryByRole(root, "button", { name: "Open Extensions" })).toBeNull();
    return;
  }
  expect(alert.textContent).not.toContain("Ask an admin");
  fireEvent.click(button("Open Extensions"));
  await waitFor(() => getByRole(root, "heading", { name: "Catalog" }));
  expect(queryByRole(document.body, "button", { name: "Discard" })).toBeNull();
});

test("another add error keeps its own text and marks the field", async () => {
  popupStub();
  mount({ add: () => new Response("MCP server URL must be HTTP or HTTPS without embedded credentials", { status: 400 }) });
  await openAdd();
  submitUrl();
  await waitFor(() => expect(getByRole(root, "alert").textContent).toBe("MCP server URL must be HTTP or HTTPS without embedded credentials"));
  expect(field().getAttribute("aria-invalid")).toBe("true");
});

test("in the desktop app, a custom extension signs in with the default browser, with and without its own OAuth app", async () => {
  document.documentElement.setAttribute("data-mage-desktop", "");
  try {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const authorized = () => Response.json({ server: { ...server, auth: "oauth" }, authorizationUrl: "https://accounts.example/x" });
    mount({ add: (gateway) => { gateway.added(); return authorized(); } });
    await openAdd();
    submitUrl();
    await waitFor(() => expect(open.mock.calls).toEqual([["https://accounts.example/x", "_blank", "noopener,noreferrer"]]));
    expect(getByText(root, "Finish sign-in in your browser…").getAttribute("role")).toBe("status");
    expect(queryByText(root, "Finish the sign-in in the new window.")).toBeNull();
    fireEvent.click(button("Cancel"));
    expect(queryByText(root, "Finish sign-in in your browser…")).toBeNull();

    dispose!();
    document.body.replaceChildren();
    open.mockClear();
    mount({ add: appGateway() });
    await openStep();
    fillApp();
    await save();
    await waitFor(() => expect(open.mock.calls).toEqual([["https://accounts.example/x", "_blank", "noopener,noreferrer"]]));
    getByText(root, "Finish sign-in in your browser…");
    getByRole(root, "button", { name: "Cancel" });
  } finally {
    document.documentElement.removeAttribute("data-mage-desktop");
  }
});
