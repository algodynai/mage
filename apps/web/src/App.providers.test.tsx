// @vitest-environment jsdom
import { findByRole, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

const user: { id: string; name: string; email: string; role?: string } = { id: "user-1", name: "Alice", email: "alice@example.test" };
vi.mock("./auth/client", () => ({
  useSession: () => () => ({ data: { user, session: { id: "session-1" } }, isPending: false }),
  signOut: vi.fn(),
}));

let root: HTMLDivElement;
let dispose: (() => void) | undefined;
let capabilities: { multiUser: boolean; desktopSetup: boolean; modelAccess?: boolean; remoteAccess?: string };
/** A linked gateway, which is multi-user. By default its link owner is a superadmin who has the page there. */
let linked: string | undefined;
let linkedCapabilities: { modelAccess?: boolean; user?: { id: string; role: string } };
/** Each request of the page, as method and path. */
let requests: string[];
let linkedAttempts: object[];
let linkedOffline: boolean;
const loginFailure = "Mage can’t use your Claude subscription. Sign in again, or pick another model.";
/** The link that `linked` is now, and the logins that a delete reached. */
let linkGeneration: string | undefined;
let removed: string[];
/** A second linked gateway with the page, which has its own logins. */
let secondLinked: string | undefined;

beforeEach(() => {
  capabilities = { multiUser: false, desktopSetup: true };
  linked = undefined;
  linkedCapabilities = { modelAccess: true, user: { id: "operator", role: "superadmin" } };
  requests = [];
  linkedAttempts = [];
  linkedOffline = false;
  secondLinked = undefined;
  linkGeneration = undefined;
  removed = [];
  delete user.role;
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readonly readyState = 0;
    close() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    requests.push(`${init?.method ?? "GET"} ${path}`);
    if (linked && path === "/api/relay/gateways") return Response.json({ gateways: [linked, ...(secondLinked ? [secondLinked] : [])].map((name) => ({ name })) });
    if (secondLinked && path === `/api/relay/gateways/${secondLinked}/api/capabilities`) return Response.json({ multiUser: true, extensions: {}, modelAccess: true, user: { id: "operator", role: "superadmin" } });
    if (secondLinked && path.startsWith(`/api/relay/gateways/${secondLinked}/api/model-access`)) return Response.json({ owned: [], attempts: [], apiKeyProviders: [], cliRuntimes: [], oauthProviders: [] });
    if (linked && path === `/api/relay/gateways/${linked}/api/capabilities`) {
      if (linkedOffline) return Response.json({ error: "gateway_offline" }, { status: 502 });
      return Response.json({ multiUser: true, extensions: {}, ...linkedCapabilities });
    }
    if (path === "/api/capabilities") return Response.json({ ...capabilities, extensions: {}, agents: [], relayLink: { available: !!linked }, apps: { available: false }, version: 2, ...(capabilities.multiUser ? { user } : {}) });
    if (path === "/api/agents/fern%40Harbor") return Response.json({ id: "fern@Harbor", name: "Fern", gateway: "Harbor", model: { model: "fixture" } });
    if (path === "/api/agents/fern%40Harbor/history") {
      const meta = { stopReason: "error", failure: { kind: "generic", page: "providers" } };
      return Response.json({ sessionId: "s1", isStreaming: false, messages: [{ role: "assistant", content: [{ type: "text", text: loginFailure }], timestamp: 2, meta }] });
    }
    if (path === "/api/desktop-setup") return Response.json({ wizardExited: true, completed: true });
    if (path === "/api/model-access/models") return Response.json({ models: [] });
    // As the relay: a call for an earlier link of this name does not pass.
    const pinned = new Headers(init?.headers).get("x-mage-link");
    if (linkGeneration && pinned && pinned !== linkGeneration) return Response.json({ error: "link_changed", message: "This link changed. Reload the page." }, { status: 409 });
    if (init?.method === "DELETE") { removed.push(path); return Response.json({}); }
    if (linked && path === `/api/relay/gateways/${linked}/api/model-access`) return Response.json({ owned: [{ providerId: "openrouter", type: "api_key", name: "OpenRouter" }], attempts: linkedAttempts, apiKeyProviders: [], cliRuntimes: [], oauthProviders: [] }, { headers: linkGeneration ? { "x-mage-link": linkGeneration } : {} });
    if (linked && path.startsWith(`/api/relay/gateways/${linked}/api/model-access/oauth/attempts/`)) return Response.json(linkedAttempts[0]);
    if (path === "/api/model-access") return Response.json({ owned: [], attempts: [], apiKeyProviders: [], cliRuntimes: [], oauthProviders: [] });
    return Response.json([]);
  }));
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  dispose?.();
  root.remove();
  resetCapabilitiesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = (url: string) => {
  window.history.pushState({}, "", url);
  dispose = render(() => <App />, root);
};
const settingsNav = () => within(getByRole(root, "navigation", { name: "Settings" }));

it("shows Providers under This computer, between Features and Local CLIs", async () => {
  open("/settings/providers");
  await findByRole(root, "heading", { level: 1, name: "Providers" });
  expect(location.pathname).toBe("/settings/providers");
  const links = settingsNav().getAllByRole("link").map((link) => link.getAttribute("href"));
  const at = links.indexOf("/settings/providers");
  expect(links.slice(at - 1, at + 2)).toEqual(["/settings/features", "/settings/providers", "/settings/local-clis"]);
  await waitFor(() => expect(getByRole(root, "region", { name: "Claude subscription" })).toBeTruthy());
});

it.each([
  ["desktop setup is off", { multiUser: false, desktopSetup: false }, "/settings/providers"],
  ["the gateway is multi-user", { multiUser: true, desktopSetup: true }, "/settings/providers"],
  ["the URL names a gateway", { multiUser: false, desktopSetup: true }, "/settings/providers?gateway=remote"],
  ["the URL has an empty gateway", { multiUser: false, desktopSetup: true }, "/settings/providers?gateway="],
  ["the URL names two gateways", { multiUser: false, desktopSetup: true }, "/settings/providers?gateway=a&gateway=b"],
])("goes to General when %s", async (_name, next, url) => {
  capabilities = next;
  open(url);
  await waitFor(() => expect(location.pathname).toBe("/settings/general"));
  expect(queryByRole(root, "heading", { level: 1, name: "Providers" })).toBeNull();
});

it.each([
  ["desktop setup is off", { multiUser: false, desktopSetup: false }],
  ["the gateway is multi-user", { multiUser: true, desktopSetup: true }],
])("has no Providers item when %s", async (_name, next) => {
  capabilities = next;
  open("/settings/general");
  await findByRole(root, "heading", { level: 1, name: "General" });
  await waitFor(() => expect(settingsNav().getByRole("link", { name: "General" })).toBeTruthy());
  expect(settingsNav().queryByRole("link", { name: "Providers" })).toBeNull();
});

/** What a multi-user gateway says to each role. */
const asRole = (role: string) => {
  user.role = role;
  capabilities = { multiUser: true, desktopSetup: false, ...(role === "superadmin" ? { modelAccess: true } : {}) };
};
const adminProviders = "/settings/admin/providers";

it.each([adminProviders, "/settings/providers"])("shows a superadmin of a multi-user gateway Providers in Administration, from %s", async (url) => {
  asRole("superadmin");
  open(url);
  await findByRole(root, "heading", { level: 1, name: "Providers" });
  await waitFor(() => expect(location.pathname).toBe(adminProviders));
  const links = settingsNav().getAllByRole("link").map((link) => link.getAttribute("href"));
  expect(links[links.indexOf(adminProviders) - 1]).toBe("/settings/admin/features");
  expect(links).not.toContain("/settings/providers");
  await waitFor(() => expect(getByRole(root, "region", { name: "Claude subscription" })).toBeTruthy());
});

it.each([
  ["an admin", "admin", adminProviders],
  ["an admin", "admin", "/settings/providers"],
  ["a member", "user", adminProviders],
  ["a member", "user", "/settings/providers"],
  ["a superadmin who names a gateway", "superadmin", `${adminProviders}?gateway=remote`],
  ["a superadmin who names a gateway on the short link", "superadmin", "/settings/providers?gateway=remote"],
])("gives %s no page: %s, %s goes to General", async (_who, role, url) => {
  asRole(role);
  open(url);
  await waitFor(() => expect(location.pathname).toBe("/settings/general"));
  expect(queryByRole(root, "heading", { level: 1, name: "Providers" })).toBeNull();
});

it.each(["admin", "user"])("has no Providers item for a multi-user %s", async (role) => {
  asRole(role);
  open("/settings/general");
  await findByRole(root, "heading", { level: 1, name: "General" });
  await waitFor(() => expect(settingsNav().getByRole("link", { name: "General" })).toBeTruthy());
  expect(settingsNav().queryByRole("link", { name: "Providers" })).toBeNull();
});

const linkedProviders = `${adminProviders}?gateway=Harbor`;
const linkHarbor = () => {
  linked = "Harbor";
  capabilities = { multiUser: false, desktopSetup: false };
};
const linkedAccess = "/api/relay/gateways/Harbor/api/model-access";

it("shows Providers of a linked gateway in Administration, and asks only that gateway", async () => {
  linkHarbor();
  open("/settings/general");
  const item = await waitFor(() => settingsNav().getByRole("link", { name: "Providers" }));
  expect(item.getAttribute("href")).toBe(linkedProviders);
  const links = settingsNav().getAllByRole("link").map((link) => link.getAttribute("href"));
  expect(links[links.indexOf(linkedProviders) - 1]).toBe("/settings/admin/features?gateway=Harbor");
  item.click();
  await waitFor(() => expect(getByRole(root, "region", { name: "OpenRouter API key" })).toBeTruthy());
  expect(location.pathname + location.search).toBe(linkedProviders);
  expect(root.textContent).toContain("The logins and API keys Mage uses to run models on this gateway.");
  expect(requests).toContain(`GET ${linkedAccess}`);
  expect(requests.filter((row) => row.includes("/api/model-access"))).toEqual(requests.filter((row) => row.includes(linkedAccess)));
});

const shortLinked = "/settings/providers?gateway=Harbor";

it("moves the short link of a linked gateway to its Administration page", async () => {
  linkHarbor();
  open(shortLinked);
  await findByRole(root, "heading", { level: 1, name: "Providers" });
  await waitFor(() => expect(location.pathname + location.search).toBe(linkedProviders));
});

it.each([
  ["an older gateway", { user: { id: "operator", role: "superadmin" } }],
  ["a gateway where the link owner is an admin", { user: { id: "operator", role: "admin" } }],
  ["a gateway where the link owner is a member", { user: { id: "operator", role: "user" } }],
])("has no page and no item for %s", async (_name, next) => {
  linkHarbor();
  linkedCapabilities = next;
  for (const url of [linkedProviders, shortLinked]) {
    open(url);
    await waitFor(() => expect(location.pathname).toBe("/settings/general"));
    await waitFor(() => expect(settingsNav().getByRole("link", { name: "General" })).toBeTruthy());
    expect(settingsNav().queryByRole("link", { name: "Providers" })).toBeNull();
    expect(queryByRole(root, "alert")).toBeNull();
    dispose!();
  }
  dispose = undefined;
  expect(requests.filter((row) => row.includes("/api/model-access"))).toEqual([]);
});

it("offers a Retry when the linked gateway does not answer, and shows the page after it", async () => {
  linkHarbor();
  linkedOffline = true;
  open(linkedProviders);
  await waitFor(() => expect(root.textContent).toContain("Could not read your permissions on Harbor."));
  expect(location.pathname).toBe(adminProviders);
  linkedOffline = false;
  within(getByRole(root, "alert")).getByRole("button", { name: "Retry" }).click();
  await waitFor(() => expect(getByRole(root, "region", { name: "OpenRouter API key" })).toBeTruthy());
});

it("sends each change for the link that the page read, and shows the refusal of a newer link", async () => {
  linkHarbor();
  linkGeneration = "first-link";
  open(linkedProviders);
  await waitFor(() => expect(getByRole(root, "region", { name: "OpenRouter API key" })).toBeTruthy());
  // Another tab links another gateway with the same name.
  linkGeneration = "second-link";
  within(getByRole(root, "region", { name: "OpenRouter API key" })).getByRole("button", { name: "More for OpenRouter" }).click();
  (await findByRole(root, "menuitem", { name: "Remove key" })).click();
  within(await findByRole(document.body, "alertdialog")).getByRole("button", { name: "Remove key" }).click();
  await waitFor(() => expect(document.body.textContent).toContain("This link changed. Reload the page."));
  expect(removed).toEqual([]);
});

it("says that an ended link has no access, as the other linked administration pages do", async () => {
  linkHarbor();
  // A linked gateway that refuses the key answers its capabilities with no user.
  linkedCapabilities = {};
  open(linkedProviders);
  await waitFor(() => expect(getByRole(root, "alert").textContent).toBe("You do not have access to this page."));
  expect(location.pathname).toBe(adminProviders);
  expect(requests.filter((row) => row.includes("/api/model-access"))).toEqual([]);
});

it("shows and polls nothing of the gateway that the user left", async () => {
  linkHarbor();
  secondLinked = "Quay";
  linkedAttempts = [{ handle: "h1", provider: "anthropic", state: "waiting-code", authUrl: "https://claude.ai/oauth/authorize?state=harbor" }];
  open(linkedProviders);
  await waitFor(() => expect(getByRole(root, "link", { name: "Open the Claude sign-in page" })).toBeTruthy());
  window.history.pushState({}, "", `${adminProviders}?gateway=Quay`);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await waitFor(() => expect(requests).toContain("GET /api/relay/gateways/Quay/api/model-access"));
  await waitFor(() => expect(root.textContent).toContain("No keys saved."));
  expect(queryByRole(root, "link", { name: "Open the Claude sign-in page" })).toBeNull();
  expect(queryByRole(root, "region", { name: "OpenRouter API key" })).toBeNull();
  requests = [];
  // Longer than one poll of an open sign-in.
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(requests.filter((row) => row.includes("/Harbor/api/model-access"))).toEqual([]);
});

it("gives a signed-in device no Providers of a linked gateway", async () => {
  linkHarbor();
  capabilities.remoteAccess = "device";
  open(linkedProviders);
  await waitFor(() => expect(location.pathname).toBe("/settings/general"));
  await waitFor(() => expect(settingsNav().getByRole("link", { name: "Agent management" })).toBeTruthy());
  expect(settingsNav().queryByRole("link", { name: "Providers" })).toBeNull();
  expect(requests.filter((row) => row.includes("/api/model-access"))).toEqual([]);
});

it.each([
  ["opens Providers of that gateway", "superadmin", linkedProviders],
  ["has no button without the page there", "user", undefined],
])("on a failed login of a linked agent, %s", async (_name, role, href) => {
  linkHarbor();
  capabilities.desktopSetup = true;
  linkedCapabilities = { user: { id: "operator", role }, ...(role === "superadmin" ? { modelAccess: true } : {}) };
  open("/chat/fern%40Harbor");
  await waitFor(() => expect(root.querySelector(".login-failure")?.textContent).toContain(loginFailure));
  await waitFor(() => expect(requests).toContain("GET /api/relay/gateways/Harbor/api/capabilities"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(queryByRole(root, "link", { name: "Open Providers" })?.getAttribute("href")).toBe(href);
});

it("sends a single-user gateway from the Administration URL to General", async () => {
  open(adminProviders);
  await waitFor(() => expect(location.pathname).toBe("/settings/general"));
});
