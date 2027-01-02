// @vitest-environment jsdom
import { findByRole, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

const user = { id: "user-1", name: "Alice", email: "alice@example.test" };
vi.mock("./auth/client", () => ({
  useSession: () => () => ({ data: { user, session: { id: "session-1" } }, isPending: false }),
  signOut: vi.fn(),
}));

let root: HTMLDivElement;
let dispose: (() => void) | undefined;
let capabilities: { multiUser: boolean; desktopSetup: boolean };

beforeEach(() => {
  capabilities = { multiUser: false, desktopSetup: true };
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
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), location.origin).pathname;
    if (path === "/api/capabilities") return Response.json({ ...capabilities, extensions: {}, agents: [], apps: { available: false }, version: 2, ...(capabilities.multiUser ? { user } : {}) });
    if (path === "/api/desktop-setup") return Response.json({ wizardExited: true, completed: true });
    if (path === "/api/model-access/models") return Response.json({ models: [] });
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
