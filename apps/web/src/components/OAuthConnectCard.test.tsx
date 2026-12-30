// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import type { ComponentProps } from "solid-js";
import { OAuthConnectCard } from "./OAuthConnectCard";
import { useRequester } from "../lib/requester";
import { activeScope, scopeTabLabels, selectScope } from "./CredentialScopeTabs.testing";

vi.mock("../auth/client", () => ({
  useSession: () => () => ({ data: { user: { id: "alice" } } }),
}));

// The page owns the requester and hands it to the card.
function Card(props: Omit<ComponentProps<typeof OAuthConnectCard>, "requester">) {
  const requester = useRequester(() => props.gateway);
  return <OAuthConnectCard {...props} requester={requester} />;
}

function selectScopeOrSegment(panel: boolean) {
  if (panel) getByRole(document.body, "radio", { name: "Just me" }).click();
  else selectScope(document, "personal");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
let dispose: (() => void) | undefined;
beforeEach(() => setCapabilitiesForTests({ multiUser: true }));
afterEach(resetCapabilitiesForTests);
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OAuthConnectCard scope", () => {
  it("offers a direct reconnect without credential scope wording on single-user gateways", async () => {
    setCapabilitiesForTests({ multiUser: false });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      state: "needs_reconnect", connected: false, provider: "google", canConfigureTeam: true,
    })));
    const assign = vi.fn();
    vi.stubGlobal("location", { href: "http://localhost/connections", pathname: "/connections", search: "", hash: "", assign });
    dispose = render(() => <Card agentId="probe" provider="google" label="Google" />, document.body);
    await flush();

    expect(queryByRole(document.body, "tablist")).toBeNull();
    expect(document.body.textContent).toContain("The connection needs reconnecting.");
    getByRole(document.body, "button", { name: "Reconnect" }).click();
    expect(assign).toHaveBeenCalledWith("/api/oauth/google/authorize?agent=probe&scope=team&returnTo=%2Fconnections");
  });

  it("shows each scope's own connection and both states on the tab pills", async () => {
    const fetchMock = vi.fn(async (input: string) => new Response(JSON.stringify(input.includes("scope=personal")
      ? { connected: true, provider: "google", account: "alice@example.test", scopes: [] }
      : { state: "needs_reconnect", connected: false, provider: "google" })));
    vi.stubGlobal("fetch", fetchMock);
    dispose = render(() => <Card agentId="probe" provider="google" label="Google" />, document.body);
    await flush();
    selectScope(document, "personal");
    await flush();
    expect(document.querySelector(".cred-tabs-panel")?.textContent).toContain("alice@example.test");
    const pills = Array.from(document.querySelectorAll<HTMLElement>(".cred-tab-status")).map((pill) => [pill.textContent, pill.dataset.tone]);
    expect(pills).toEqual([["Connected", "ok"], ["Reconnect", "error"]]);
    selectScope(document, "team");
    await flush();
    expect(document.querySelector(".cred-tabs-panel")?.textContent).not.toContain("alice@example.test");
  });

  it("starts and disconnects the selected personal scope", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ connected: false, provider: "google" })));
    vi.stubGlobal("fetch", fetchMock);
    const assign = vi.fn();
    vi.stubGlobal("location", { href: "http://localhost/connections?agent=probe", pathname: "/connections", search: "?agent=probe", hash: "", assign });
    dispose = render(() => <Card agentId="probe" provider="google" label="Google" />, document.body);
    await flush();
    selectScope(document, "personal");
    await flush();
    document.querySelector<HTMLButtonElement>(".oauth-btn-primary")!.click();
    expect(assign).toHaveBeenCalledWith("/api/oauth/google/authorize?agent=probe&scope=personal&returnTo=%2Fconnections%3Fagent%3Dprobe");
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ connected: true, provider: "google", scopes: [] })));
    window.dispatchEvent(new Event("focus"));
    await flush();
    document.querySelector<HTMLButtonElement>(".oauth-btn-danger")!.click();
    await flush();
    expect(fetchMock).toHaveBeenCalledWith("/api/oauth/google/disconnect?agent=probe&scope=personal", { method: "POST", credentials: "include" });
  });

  it("shows feedback while the sign-in page loads and resets it when Back restores the page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ connected: false, provider: "google" }))));
    vi.stubGlobal("location", { href: "http://localhost/connections?agent=probe", pathname: "/connections", search: "?agent=probe", hash: "", assign: vi.fn() });
    dispose = render(() => <Card agentId="probe" provider="google" label="Google" />, document.body);
    await flush();
    const button = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((item) => /Connect Google|Redirecting/.test(item.textContent ?? ""))!;
    button().click();
    expect(button().textContent).toBe("Redirecting…");
    expect(button().disabled).toBe(true);
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(button().textContent).toBe("Connect Google");
    expect(button().disabled).toBe(false);
  });

  it("opens on the connected team tab, read-only for non-admins, when Just me is not set up", async () => {
    const fetchMock = vi.fn(async (input: string) => new Response(JSON.stringify(input.includes("scope=team")
      ? { connected: true, provider: "google", account: "team@example.test", scopes: [], canConfigureTeam: false }
      : { connected: false, provider: "google", canConfigureTeam: false })));
    vi.stubGlobal("fetch", fetchMock);
    dispose = render(() => <Card agentId="probe" provider="google" label="Google" />, document.body);
    await flush();
    await flush();
    expect(scopeTabLabels(document)).toEqual(["Just me", "Whole team"]);
    expect(activeScope(document)).toBe("team");
    expect(document.body.textContent).toContain("team@example.test");
    expect(document.body.textContent).toContain("managed by an admin");
    expect(document.querySelector(".oauth-btn")).toBeNull();

    selectScope(document, "personal");
    await flush();
    expect(activeScope(document)).toBe("personal");
    expect(document.querySelector(".oauth-btn-primary")).not.toBeNull();
  });

  it("tells non-admins an admin must set up a missing team connection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ connected: false, provider: "google", canConfigureTeam: false }))));
    dispose = render(() => <Card agentId="probe" provider="google" label="Google" />, document.body);
    await flush();
    await flush();
    selectScope(document, "team");
    await flush();
    expect(document.body.textContent).toContain("An admin must connect it");
    expect(document.querySelector(".oauth-btn")).toBeNull();
  });
});

it("opens local popup mode without a returnTo and leaves the current page in place", async () => {
  setCapabilitiesForTests({ multiUser: false });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ connected: false, provider: "google" })));
  const assign = vi.fn();
  vi.stubGlobal("location", { origin: "http://localhost", href: "http://localhost/chat", pathname: "/chat", search: "", hash: "", assign });
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockImplementation(() => popup as unknown as Window);
  dispose = render(() => <Card agentId="probe" provider="google" label="Google" popup />, document.body);
  await flush();
  getByRole(document.body, "button", { name: "Connect Google" }).click();
  await waitFor(() => expect(popup.location.href).toBe("http://localhost/api/oauth/google/authorize?agent=probe&scope=team"));
  expect(assign).not.toHaveBeenCalled();
});

it.each([
  ["keeps waiting for an unchanged grant", 100],
  ["denies a changed grant missing required access", 200],
] as const)("%s", async (_outcome, connectedAt) => {
  setCapabilitiesForTests({ multiUser: false });
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  const onConnected = vi.fn();
  const poll = vi.fn();
  vi.stubGlobal("fetch", async () => {
    if (popup.location.href) poll();
    return Response.json({
      connected: true, provider: "google", scopes: ["read"], connectedAt: popup.location.href ? connectedAt : 100,
    });
  });
  dispose = render(() => <Card agentId="probe" provider="google" label="Google" scopes={["read", "write"]} popup onConnected={onConnected} />, document.body);
  (await waitFor(() => getByRole(document.body, "button", { name: "Grant Google access" }))).click();
  await waitFor(() => expect(poll).toHaveBeenCalled());
  await flush();

  if (connectedAt === 100) {
    expect(getByRole(document.body, "button", { name: "Cancel" })).toBeTruthy();
    expect(queryByRole(document.body, "alert")).toBeNull();
    expect(popup.close).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(getByRole(document.body, "alert").textContent).toBe("The provider did not grant the required access."));
    expect(queryByRole(document.body, "button", { name: "Cancel" })).toBeNull();
    expect(popup.close).toHaveBeenCalledOnce();
  }
  expect(onConnected).not.toHaveBeenCalled();
});

it("opens the popup before reading the baseline and uses the scopes returned by Save", async () => {
  setCapabilitiesForTests({ multiUser: false });
  const popup = { location: { href: "" }, closed: false, close: vi.fn() };
  const open = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  const saveSettings = vi.fn(async () => ["write"]);
  const onConnected = vi.fn();
  let holdBaseline = false;
  const disconnected = { connected: false, provider: "google" };
  let finishBaseline: (() => void) | undefined;
  vi.stubGlobal("fetch", async () => {
    if (holdBaseline) {
      expect(open).toHaveBeenCalledOnce();
      holdBaseline = false;
      return new Promise<Response>((resolve) => { finishBaseline = () => resolve(Response.json(disconnected)); });
    }
    return Response.json(popup.location.href ? { connected: true, provider: "google", scopes: ["write"] } : disconnected);
  });
  dispose = render(() => <Card agentId="probe" provider="google" label="Google" scopes={["read"]} popup
    hasUnsavedSettings={() => true} saveSettings={saveSettings} onConnected={onConnected} />, document.body);
  const connect = await waitFor(() => getByRole(document.body, "button", { name: "Connect Google" }));
  holdBaseline = true;
  connect.click();
  expect(open).toHaveBeenCalledOnce();
  expect(finishBaseline).toBeTypeOf("function");
  expect(saveSettings).not.toHaveBeenCalled();
  expect(popup.location.href).toBe("");
  finishBaseline?.();

  await waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
  expect(saveSettings).toHaveBeenCalledOnce();
  expect(popup.location.href).toBe(window.location.origin + "/api/oauth/google/authorize?agent=probe&scopes=write&scope=team");
  expect(popup.close).toHaveBeenCalledOnce();
});

describe("OAuthConnectCard in the desktop app", () => {
  const providerUrl = "https://provider.example.test/authorize?state=abc";
  afterEach(() => document.documentElement.removeAttribute("data-mage-desktop"));

  it.each([
    { layout: "the standalone page", popup: false, panel: false },
    { layout: "the settings card", popup: true, panel: false },
    { layout: "the panel section", popup: true, panel: true },
    { layout: "the standalone page Reconnect", popup: false, panel: false, reconnect: true },
  ])("opens $layout sign-in in the default browser and stays in place", async ({ popup, panel, reconnect }) => {
    document.documentElement.setAttribute("data-mage-desktop", "");
    let connected = false;
    const starts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.startsWith("/api/oauth/google/authorize")) {
        starts.push(input);
        return Response.json({ authorizationUrl: providerUrl });
      }
      return Response.json({ connected, state: connected ? "connected" : reconnect ? "needs_reconnect" : "disconnected", provider: "google", scopes: [] });
    }));
    const assign = vi.fn();
    vi.stubGlobal("location", { href: "http://localhost/connections", origin: "http://localhost", pathname: "/connections", search: "", hash: "", assign });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    dispose = render(() => <Card agentId="probe" provider="google" label="Google" popup={popup}
      panel={panel ? { result: () => undefined, guard: (proceed) => proceed(), hasEdits: () => false, onChanged: () => undefined } : undefined} />, document.body);
    await flush();
    selectScopeOrSegment(panel);
    await flush();

    getByRole(document.body, "button", { name: reconnect ? "Reconnect" : "Connect Google" }).click();

    await waitFor(() => expect(open.mock.calls).toEqual([[providerUrl, "_blank", "noopener,noreferrer"]]));
    expect(starts).toEqual(["/api/oauth/google/authorize?agent=probe&scope=personal"]);
    expect(assign).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Finish sign-in in your browser…");
    expect(document.body.textContent).not.toContain("new window");
    expect(getByRole(document.body, "button", { name: "Cancel" })).toBeTruthy();
    connected = true;
    await waitFor(() => expect(queryByRole(document.body, "button", { name: /Connect Google|Reconnect|Waiting for sign-in/ })).toBeNull(), { timeout: 4_000 });
    expect(document.body.textContent).not.toContain("Finish sign-in");
  });
});
