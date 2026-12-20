// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batch, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Suspense, type JSX } from "solid-js";
import { setCapabilitiesForTests, resetCapabilitiesForTests } from "../lib/capabilities";
import { PairingApiError } from "../api/connections";
import { within } from "@testing-library/dom";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import type { GatewayList } from "../api/gateway";

const { useSessionMock, fetchPairingsMock, unpairMock, fetchMock, fetchGatewayListMock } = vi.hoisted(() => ({
  useSessionMock: vi.fn(),
  fetchPairingsMock: vi.fn(),
  unpairMock: vi.fn(),
  fetchMock: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
  fetchGatewayListMock: vi.fn<() => Promise<GatewayList>>(),
}));
vi.mock("../auth/client", () => ({ useSession: useSessionMock }));
vi.mock("../api/gateway", async (original) => ({ ...(await original<typeof import("../api/gateway")>()), fetchGatewayList: fetchGatewayListMock }));
vi.mock("../api/connections", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/connections")>(),
  fetchSlackPairings: fetchPairingsMock,
  unpairSlackAccount: unpairMock,
}));

import { AccountConnections } from "./AccountConnections";

function mountPage(history = createMemoryHistory()) {
  history.set({ value: "/settings/pairings", replace: true });
  return render(() => (
    <MemoryRouter history={history} root={(props: { children?: JSX.Element }) => <Suspense>{props.children}</Suspense>}>
      <Route path="/settings/pairings" component={AccountConnections} />
    </MemoryRouter>
  ), root);
}

let root: HTMLDivElement;
let dispose: () => void;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const noon = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12).getTime();
const linkedAt = noon(2024, 1, 1);
const pairing = { workspaceId: "T1", slackUserId: "U1", pairedAt: noon(2024, 11, 12) };

beforeEach(() => {
  fetchPairingsMock.mockReset();
  unpairMock.mockReset();
  fetchGatewayListMock.mockReset().mockResolvedValue({ state: "unavailable" });
  fetchMock.mockReset().mockImplementation(async () => Response.json({ links: [] }));
  vi.stubGlobal("fetch", fetchMock);
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  dispose?.();
  root.remove();
  vi.unstubAllGlobals();
  resetCapabilitiesForTests();
});

describe("AccountConnections", () => {
  it("lists linked Threadit and Mattermost accounts and explains how to connect", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([]);
    fetchMock.mockResolvedValueOnce(Response.json({ links: [
      { id: "link-threadit", surface: "threadit", scope: "https://board.example.test", externalId: "31", username: "river", linkedAt },
      { id: "link-mattermost", surface: "mattermost", scope: "https://chat.example.test", externalId: "user-ember", username: "ember", linkedAt },
    ] }));
    dispose = mountPage();
    await tick();
    expect(fetchMock).toHaveBeenCalledWith("/api/surface-links", expect.objectContaining({ credentials: "include" }));
    const screen = within(root);
    const river = within(screen.getByText("@river").closest("li") as HTMLElement);
    expect(river.getByText("Threadit")).toBeTruthy();
    expect(river.getByText("https://board.example.test · Linked Jan 1, 2024")).toBeTruthy();
    expect(river.getByRole("button", { name: "Unlink" })).toBeTruthy();
    const ember = within(screen.getByText("@ember").closest("li") as HTMLElement);
    expect(ember.getByText("Mattermost")).toBeTruthy();
    expect(ember.getByText("https://chat.example.test · Linked Jan 1, 2024")).toBeTruthy();
  });

  it("unlinks an account and refreshes the displayed links", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([]);
    fetchMock
      .mockResolvedValueOnce(Response.json({ links: [{ id: "link-threadit", surface: "threadit", scope: "https://board.example.test", externalId: "31", username: "river", linkedAt }] }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ links: [] }));
    dispose = mountPage();
    await tick();
    expect(root.textContent).toContain("@river");
    root.querySelector<HTMLButtonElement>("button")!.click();
    await tick();
    expect(fetchMock).toHaveBeenCalledWith("/api/surface-links/link-threadit", expect.objectContaining({ method: "DELETE", credentials: "include" }));
    expect(root.textContent).not.toContain("@river");
    expect(within(root).queryByRole("region", { name: "Threadit and Mattermost accounts" })).toBeNull();
  });

  it("says nothing about Threadit or Mattermost when no account is linked", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([]);
    dispose = mountPage();
    await tick();
    const empty = within(within(root).getByRole("status"));
    expect(empty.getByRole("heading", { name: "No paired accounts" })).toBeTruthy();
    expect(root.textContent).toContain("Send !pair to any agent in Slack or Mattermost, then follow its link to sign in here.");
    expect(root.textContent).not.toContain("Threadit");
  });

  it("keeps pending unlink state scoped to the account that started it", async () => {
    const [session, setSession] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([]);
    let finishAlice!: (response: Response) => void;
    let finishBob!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(Response.json({ links: [{ id: "alice-link", surface: "threadit", scope: "https://board.example.test", externalId: "31", username: "river", linkedAt }] }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finishAlice = resolve; }))
      .mockResolvedValueOnce(Response.json({ links: [{ id: "bob-link", surface: "mattermost", scope: "https://chat.example.test", externalId: "user-ember", username: "ember", linkedAt }] }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finishBob = resolve; }))
      .mockResolvedValueOnce(Response.json({ links: [] }));
    dispose = mountPage();
    await tick();
    root.querySelector<HTMLButtonElement>("button")!.click();
    expect(root.textContent).toContain("Removing…");
    setSession({ data: { user: { id: "bob" } } });
    await tick();
    expect(root.textContent).not.toContain("@river");
    const bobButton = root.querySelector<HTMLButtonElement>("button")!;
    expect(bobButton.disabled).toBe(false);
    bobButton.click();
    finishAlice(Response.json({ ok: true }));
    await tick();
    expect(root.textContent).toContain("@ember");
    expect(bobButton.disabled).toBe(true);
    expect(bobButton.textContent).toBe("Removing…");
    finishBob(Response.json({ ok: true }));
    await tick();
    expect(fetchMock.mock.calls.filter((call) => call[1]?.method === "DELETE").map((call) => call[0])).toEqual([
      "/api/surface-links/alice-link", "/api/surface-links/bob-link",
    ]);
    expect(within(root).queryByRole("region", { name: "Threadit and Mattermost accounts" })).toBeNull();
  });

  it("ignores a late linked-account response after the signed-in account changes", async () => {
    const [session, setSession] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([]);
    let finishAlice!: (response: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finishAlice = resolve; }))
      .mockResolvedValueOnce(Response.json({ links: [{ id: "bob-link", surface: "mattermost", scope: "https://chat.example.test", externalId: "user-ember", username: "ember", linkedAt }] }));
    dispose = mountPage();
    await tick();
    setSession({ data: { user: { id: "bob" } } });
    await tick();
    expect(root.textContent).toContain("@ember");
    finishAlice(Response.json({ links: [{ id: "alice-link", surface: "threadit", scope: "https://board.example.test", externalId: "31", username: "river", linkedAt }] }));
    await tick();
    expect(root.textContent).toContain("@ember");
    expect(root.textContent).not.toContain("@river");
  });

  it("keeps Slack usable while a hung linked-account request reaches its actual timeout", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValueOnce([pairing]).mockResolvedValueOnce([]);
    unpairMock.mockResolvedValue(undefined);
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      signal = init?.signal ?? undefined;
      signal?.addEventListener("abort", () => reject(signal?.reason), { once: true });
    }));
    dispose = mountPage();
    await tick();
    expect(within(root).getByText("U1")).toBeTruthy();
    root.querySelector<HTMLButtonElement>("button")!.click();
    await tick();
    expect(unpairMock).toHaveBeenCalledWith(pairing, undefined);
    expect(within(root).getByRole("heading", { name: "No paired accounts" })).toBeTruthy();
    expect(root.textContent).not.toContain("Loading linked accounts…");
    await vi.waitFor(() => expect(signal?.aborted).toBe(true), { timeout: 10_000 });
    await tick();
    expect(within(root).getByRole("heading", { name: "No paired accounts" })).toBeTruthy();
    expect(within(root).queryByRole("region", { name: "Threadit and Mattermost accounts" })).toBeNull();
  }, 15_000);

  it("shows nothing about Threadit or Mattermost when linked accounts fail to load", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([pairing]);
    fetchMock.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));
    dispose = mountPage();
    await tick();
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(within(root).queryByRole("region", { name: "Threadit and Mattermost accounts" })).toBeNull();
    expect(root.textContent).not.toContain("Failed to load linked accounts");
    expect(within(root).getByText("U1")).toBeTruthy();
  });

  it("keeps a linked account visible and usable when unlinking fails", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([]);
    fetchMock
      .mockResolvedValueOnce(Response.json({ links: [{ id: "alice-link", surface: "threadit", scope: "https://board.example.test", externalId: "31", username: "river", linkedAt }] }))
      .mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));
    dispose = mountPage();
    await tick();
    root.querySelector<HTMLButtonElement>("button")!.click();
    await tick();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("Failed to unlink account");
    expect(root.textContent).toContain("@river");
    expect(root.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("loads and removes the signed-in user's Slack pairing", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([pairing]);
    unpairMock.mockResolvedValue(undefined);
    dispose = mountPage();
    await tick();
    expect(root.textContent).toContain("U1");
    expect(within(root).getByText("Workspace T1 · Paired Nov 12, 2024")).toBeTruthy();
    root.querySelector("button")!.click();
    await tick();
    expect(unpairMock).toHaveBeenCalledWith(pairing, undefined);
    expect(fetchPairingsMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces loading and request failures", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    let reject!: (cause: Error) => void;
    fetchPairingsMock.mockReturnValue(new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
    dispose = mountPage();
    expect(root.textContent).toContain("Loading");
    reject(new Error("service unavailable"));
    await tick();
    const alert = within(within(root).getByRole("alert"));
    expect(alert.getByText("Couldn’t load your pairings from this gateway.")).toBeTruthy();
    expect(alert.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("reads the list again when Retry is chosen after a failed read", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockRejectedValueOnce(new Error("service unavailable")).mockResolvedValue([pairing]);
    dispose = mountPage();
    await tick();
    within(within(root).getByRole("alert")).getByRole("button", { name: "Retry" }).click();
    await tick();
    expect(fetchPairingsMock).toHaveBeenCalledTimes(2);
    expect(within(root).getByText("U1")).toBeTruthy();
    expect(within(root).queryByRole("alert")).toBeNull();
  });

  it("locks every button of the group while one removal runs", async () => {
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([pairing]);
    let finish!: () => void;
    unpairMock.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    fetchMock.mockResolvedValueOnce(Response.json({ links: [
      { id: "link-threadit", surface: "threadit", scope: "https://board.example.test", externalId: "31", username: "river", linkedAt },
    ] }));
    dispose = mountPage();
    await tick();
    const screen = within(root);
    const slackRow = within(screen.getByText("U1").closest("li") as HTMLElement);
    const threaditRow = within(screen.getByText("@river").closest("li") as HTMLElement);
    const unpair = slackRow.getByRole("button", { name: "Unpair" });
    const unlink = threaditRow.getByRole("button", { name: "Unlink" });
    batch(() => {
      unpair.click();
      unlink.click();
    });
    await tick();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/surface-links/link-threadit", expect.objectContaining({ method: "DELETE" }));
    expect(slackRow.getByRole("button", { name: "Removing…" })).toHaveProperty("disabled", true);
    expect(threaditRow.getByRole("button", { name: "Unlink" })).toHaveProperty("disabled", true);
    finish();
    await tick();
    expect(threaditRow.getByRole("button", { name: "Unlink" })).toHaveProperty("disabled", false);
  });

  it("clears prior identity data and ignores a late response after account changes", async () => {
    const [session, setSession] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    let resolveAlice!: (value: unknown) => void;
    fetchPairingsMock
      .mockReturnValueOnce(new Promise((resolve) => { resolveAlice = resolve; }))
      .mockResolvedValueOnce([{ workspaceId: "T2", slackUserId: "U2", pairedAt: 2000 }]);
    dispose = mountPage();
    await tick();
    setSession({ data: { user: { id: "bob" } } });
    await tick();
    expect(root.textContent).toContain("U2");
    resolveAlice([pairing]);
    await tick();
    expect(root.textContent).toContain("U2");
    expect(root.textContent).not.toContain("U1");
  });

  it("shows one list with no group heading and the empty line on a direct multi-user gateway", async () => {
    setCapabilitiesForTests({ multiUser: true });
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockResolvedValue([]);
    dispose = mountPage();
    await tick();
    expect(within(root).getByRole("heading", { level: 1, name: "Pairings" })).toBeTruthy();
    expect(within(root).queryByRole("heading", { level: 3 })).toBeNull();
    expect(within(root).getByRole("heading", { name: "No paired accounts" })).toBeTruthy();
  });

  it("explains why this computer has no pairings when there are no linked gateways", async () => {
    setCapabilitiesForTests({ multiUser: false });
    const [session] = createSignal({ data: null, isPending: false });
    useSessionMock.mockReturnValue(session);
    dispose = mountPage();
    await tick();
    const screen = within(root);
    const status = within(screen.getByRole("status"));
    expect(status.getByText("No pairings on this gateway")).toBeTruthy();
    expect(status.getByText("This computer has no multi-user sign-in.")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Gateway" })).toBeNull();
    expect(within(root).queryByRole("alert")).toBeNull();
    expect(fetchPairingsMock).not.toHaveBeenCalled();
  });

  it("groups pairings by linked gateway, says when one has none, and shows no picker", async () => {
    setCapabilitiesForTests({ multiUser: false });
    const [session] = createSignal({ data: null, isPending: false });
    useSessionMock.mockReturnValue(session);
    fetchGatewayListMock.mockResolvedValue({ state: "ready", names: ["east", "lab"] });
    fetchMock.mockImplementation(async (input) => {
      const path = String(input);
      if (path === "/api/relay/gateways/east/api/capabilities") return Response.json({ multiUser: true, extensions: {}, user: { id: "owner-east" } });
      if (path === "/api/relay/gateways/lab/api/capabilities") return Response.json({ multiUser: true, extensions: {}, user: { id: "owner-lab" } });
      return Response.json({ links: [] });
    });
    fetchPairingsMock.mockImplementation(async (gateway?: string) => gateway === "east" ? [pairing] : []);
    dispose = mountPage();
    const screen = within(root);
    const east = await screen.findByRole("region", { name: "east" });
    const lab = screen.getByRole("region", { name: "lab" });
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["east", "lab"]);
    await vi.waitFor(() => expect(within(east).getByText("U1")).toBeTruthy());
    await vi.waitFor(() => expect(within(lab).getByRole("heading", { name: "No paired accounts" })).toBeTruthy());
    expect(within(east).queryByText("No paired accounts")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("This computer has no multi-user sign-in.")).toBeNull();
    expect(fetchPairingsMock).not.toHaveBeenCalledWith(undefined);
  });

  it("retries failed gateway discovery without showing it as an empty list", async () => {
    setCapabilitiesForTests({ multiUser: false });
    useSessionMock.mockReturnValue(() => ({ data: null, isPending: false }));
    fetchGatewayListMock.mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue({ state: "ready", names: ["lab"] });
    fetchMock.mockImplementation(async (input) => String(input).endsWith("/api/capabilities")
      ? Response.json({ multiUser: true, extensions: {}, user: { id: "owner-lab" } })
      : Response.json({ links: [] }));
    fetchPairingsMock.mockResolvedValue([]);
    dispose = mountPage();
    const screen = within(root);
    const error = within(await screen.findByRole("alert"));
    expect(error.getByText("Could not read the linked gateways.")).toBeTruthy();
    expect(screen.queryByText("This computer has no multi-user sign-in.")).toBeNull();
    error.getByRole("button", { name: "Retry" }).click();
    expect(await screen.findByRole("heading", { name: "No paired accounts" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows one notice for a linked gateway whose lists both fail, and Retry reads both again", async () => {
    setCapabilitiesForTests({ multiUser: false });
    useSessionMock.mockReturnValue(() => ({ data: null, isPending: false }));
    fetchGatewayListMock.mockResolvedValue({ state: "ready", names: ["lab"] });
    let surfaceReads = 0;
    fetchMock.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith("/api/capabilities")) return Response.json({ multiUser: true, extensions: {}, user: { id: "owner-lab" } });
      surfaceReads += 1;
      return surfaceReads === 1 ? Response.json({ error: "gateway_offline" }, { status: 502 }) : Response.json({ links: [] });
    });
    fetchPairingsMock.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([pairing]);
    dispose = mountPage();
    const lab = within(await within(root).findByRole("region", { name: "lab" }));
    const notice = within(await lab.findByRole("alert"));
    expect(notice.getByText("Couldn’t load your pairings from lab.")).toBeTruthy();
    await vi.waitFor(() => expect(surfaceReads).toBe(1));
    await tick();
    expect(lab.getAllByRole("alert")).toHaveLength(1);
    notice.getByRole("button", { name: "Retry" }).click();
    expect(await lab.findByText("U1")).toBeTruthy();
    expect(fetchPairingsMock).toHaveBeenCalledTimes(2);
    expect(surfaceReads).toBe(2);
    expect(lab.queryByRole("alert")).toBeNull();
  });

  it("keeps the other gateways when one linked gateway fails", async () => {
    setCapabilitiesForTests({ multiUser: false });
    const [session] = createSignal({ data: null, isPending: false });
    useSessionMock.mockReturnValue(session);
    fetchGatewayListMock.mockResolvedValue({ state: "ready", names: ["east", "lab"] });
    fetchMock.mockImplementation(async (input) => {
      const path = String(input);
      if (path === "/api/relay/gateways/east/api/capabilities") return Response.json({}, { status: 504 });
      if (path === "/api/relay/gateways/lab/api/capabilities") return Response.json({ multiUser: true, extensions: {}, user: { id: "owner-lab" } });
      return Response.json({ links: [] });
    });
    fetchPairingsMock.mockResolvedValue([pairing]);
    dispose = mountPage();
    const screen = within(root);
    const lab = await screen.findByRole("region", { name: "lab" });
    await vi.waitFor(() => expect(within(lab).getByText("U1")).toBeTruthy());
    const east = screen.getByRole("region", { name: "east" });
    expect(within(east).getByRole("alert").textContent).toContain("Could not read the account of the remote gateway.");
    expect(within(east).getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it.each([
    [404, "extension_disabled"],
    [503, "slack_unavailable"],
    [409, "multi_user_required"],
  ])("hides the Slack section and keeps the other channel sections for %i %s", async (status, code) => {
    setCapabilitiesForTests({ multiUser: true });
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockRejectedValue(new PairingApiError("fixed text", status, code));
    fetchMock.mockResolvedValueOnce(Response.json({ links: [{ id: "alice-link", surface: "threadit", scope: "https://board.example.test", externalId: "31", username: "river", linkedAt }] }));
    dispose = mountPage();
    await tick();
    expect(within(root).queryByRole("region", { name: "Slack pairings" })).toBeNull();
    expect(within(root).queryByRole("alert")).toBeNull();
    expect(within(root).getByRole("region", { name: "Threadit and Mattermost accounts" })).toBeTruthy();
    expect(within(root).queryByText("No paired accounts")).toBeNull();
  });

  it("keeps another 404 as an error", async () => {
    setCapabilitiesForTests({ multiUser: true });
    const [session] = createSignal({ data: { user: { id: "alice" } } });
    useSessionMock.mockReturnValue(session);
    fetchPairingsMock.mockRejectedValue(new PairingApiError("Failed to load Slack pairings", 404, "unknown_gateway"));
    dispose = mountPage();
    await tick();
    expect(within(root).getByRole("alert").textContent).toContain("Couldn’t load your pairings from this gateway.");
    expect(within(root).getByRole("region", { name: "Slack pairings" })).toBeTruthy();
  });
});
