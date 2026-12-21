// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Suspense, createRoot, type JSX } from "solid-js";
import { MemoryRouter, Route, createMemoryHistory, useParams } from "@solidjs/router";
import { createFakeGateways, relayPrefix, type FakeAnswer } from "./remote-gateway.fixture";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "./lib/capabilities";
import { refreshScheduleAlerts } from "./lib/schedule-alerts";
import { DashboardsSidebar } from "./components/DashboardsSidebar";
import { Dashboards } from "./pages/Dashboards";
import { ScheduleAlertsBanner } from "./components/ScheduleAlertsBanner";
import type { DashboardRow } from "./api/dashboards";
import type { ExtensionCatalogEntry } from "./api/extensions";

vi.mock("./auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));

const east = relayPrefix("east");
const west = relayPrefix("west");
const agent = "assistant%40east";

const remoteCapabilities = {
  version: 2, extensions: { scheduler: true, mcp: true }, agents: ["assistant"], multiUser: true,
  enableCronMonitoring: true, user: { id: "remote-alice", name: "Alice", email: "alice@example.test", role: "admin" },
};

function entry(partial: Partial<ExtensionCatalogEntry> = {}): ExtensionCatalogEntry {
  return {
    id: "exa", displayName: "Exa", description: "Exa web search", builtIn: false, enabled: true, configured: true,
    missingConfig: [], configurable: true, managedAtRoot: false, configJsonSchema: null, requiredSecrets: [],
    advancedConfigFields: [], configValues: {}, configRoutePath: null, oauth: null, tier: "toggle-only", ...partial,
  };
}

const row = (id: string, partial: Partial<DashboardRow> = {}): DashboardRow => ({
  id, agentId: "assistant", agentName: "Assistant", title: `Title ${id}`, slug: `${id}.html`, link: `/d/${id}`,
  chatHref: null, params: [], linksTo: [], updatedAt: null, publishedAt: null, legacy: false, isOwner: true,
  shared: false, ownerName: "Alice", mode: "write", pinned: false, shares: [], ...partial,
});

let gateways: ReturnType<typeof createFakeGateways>;
let container: HTMLElement;
let dispose: (() => void) | undefined;
let history: ReturnType<typeof createMemoryHistory>;
const tick = () => vi.advanceTimersByTimeAsync(0);
const text = () => container.textContent ?? "";
const button = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim().startsWith(name));
const link = (name: string) => Array.from(container.querySelectorAll<HTMLAnchorElement>("a")).find((item) => item.textContent?.includes(name));

function mount(path: string) {
  history = createMemoryHistory();
  history.set({ value: path, replace: true });
  dispose = render(() => (
    <MemoryRouter history={history} root={(props: { children?: JSX.Element }) => <Suspense>{props.children}</Suspense>}>
      <Route path="/dashboards" component={() => <><DashboardsSidebar isCurrentSection collapsed={() => false} /><Dashboards /></>} />
      <Route path="/banner/:agentId/:gateway" component={BannerPage} />
      <Route path="/review-away" component={() => <h1>Other page</h1>} />
    </MemoryRouter>
  ), container);
}

function BannerPage() {
  const params = useParams<{ agentId: string; gateway: string }>();
  return <ScheduleAlertsBanner agentId={decodeURIComponent(params.agentId)} gateway={params.gateway === "local" ? undefined : params.gateway} />;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  setCapabilitiesForTests({ extensions: { mcp: true }, multiUser: false });
  gateways = createFakeGateways();
  gateways.on("GET", "/api/agents", { json: [
    { id: "assistant", name: "Local Assistant" },
    { id: "assistant@east", name: "East Assistant", gateway: "east" },
    { id: "assistant@west", name: "West Assistant", gateway: "west" },
  ] });
  gateways.on("GET", `${east}/api/capabilities`, { json: remoteCapabilities });
  gateways.on("GET", `${west}/api/capabilities`, { json: remoteCapabilities });
  for (const host of [east, west]) {
    gateways.on("GET", `${host}/api/teams`, { json: { teams: [] } });
    gateways.on("GET", `${host}/api/admin/forks`, { json: { forks: [] } });
  }
  // The configured gateways. "quiet" has no visible agent, and it still appears in every selector.
  gateways.on("GET", "/api/relay/gateways", { json: { gateways: [{ name: "east" }, { name: "west" }, { name: "quiet" }] } });
  gateways.on("GET", `${east}/api/top-extensions`, { json: { extensions: [], mcp: [], system: { extensions: [], mcp: [] } } });
  gateways.on("GET", new RegExp(`^${east}/api/mcp/servers\\?agent=${agent}`), { json: { canConfigureTeam: true, servers: [] } });
  gateways.on("GET", `${east}/api/agents/${agent}/extensions`, { json: { extensions: [entry({ displayName: "East Exa" })] } });
  vi.stubGlobal("fetch", gateways.fetchMock);
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCapabilitiesForTests();
});

describe("Dashboards page", () => {
  const eastRows = { owned: [row("shared-id", { agentId: "assistant@east", chatHref: "/chat/assistant?dashboard=shared-id&new=1", title: "East board" })], shared: [] };
  const localRows = { owned: [row("shared-id", { title: "Local board" })], shared: [] };
  const answer = (value: unknown): FakeAnswer => ({ json: value });

  beforeEach(() => {
    gateways.on("GET", "/api/dashboards", answer(localRows));
    gateways.on("GET", `${east}/api/dashboards`, answer(eastRows));
    for (const host of [west, relayPrefix("quiet")]) {
      gateways.on("GET", `${host}/api/dashboards`, answer({ owned: [], shared: [] }));
    }
  });

  const action = (title: string, label: string) => {
    getByRole(container, "button", { name: `More actions for ${title}` }).click();
    getByRole(container, "menuitem", { name: label }).click();
  };
  const pin = (title: string) => within(dashboardRow(title)).getByRole("button", { name: "Pin" }).click();
  const dashboardRow = (title: string) => Array.from(container.querySelectorAll("li")).find((item) => within(item).queryByRole("link", { name: title }))!;
  const confirmDelete = (title: string) => within(getByRole(container, "alertdialog", { name: `Delete “${title}”?` }))
    .getByRole("button", { name: "Delete" }).click();

  it("shows all gateways by default and only the selected gateway after a choice", async () => {
    mount("/dashboards");
    await vi.waitFor(() => expect(text()).toContain("Local board"));
    await vi.waitFor(() => expect(text()).toContain("East board"));
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Gateway"]')!;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(["All computers", "This computer", "east", "west", "quiet"]);
    select.value = "east";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(text()).toContain("East board"));
    expect(text()).not.toContain("Local board");
    await vi.waitFor(() => expect(history.get()).toBe("/dashboards?gateway=east"));
    select.value = "_local";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(text()).toContain("Local board"));
    expect(text()).not.toContain("East board");
  });

  it("opens a dashboard of the gateway through the trusted route and the chat of the qualified agent", async () => {
    mount("/dashboards?gateway=east");
    await vi.waitFor(() => expect(text()).toContain("East board"));
    expect(getByRole(container, "link", { name: "East board" }).getAttribute("href")).toBe("/remote-dashboards/east/shared-id");
    expect(getByRole(container, "link", { name: "Ask Assistant" }).getAttribute("href")).toBe(`/chat/${agent}?dashboard=shared-id&new=1`);
    expect(container.querySelector('a[href^="/d/"]')).toBeNull();
  });

  it("pins, shares, and deletes with the gateway, even when the dashboard ID is the same as a local ID", async () => {
    gateways.on("PUT", `${east}/api/dashboards/shared-id/pin`, { json: { ok: true, pinned: true } });
    gateways.on("GET", `${east}/api/dashboards/recipients`, { json: { users: [] } });
    gateways.on("PATCH", `${east}/api/dashboards/shared-id/sharing`, { json: { dashboard: row("shared-id") } });
    gateways.on("DELETE", `${east}/api/dashboards/shared-id`, { json: { ok: true } });
    mount("/dashboards");
    await vi.waitFor(() => expect(text()).toContain("East board"));
    pin("East board");
    await vi.waitFor(() => expect(gateways.log()).toContain(`PUT ${east}/api/dashboards/shared-id/pin`));
    action("East board", "Manage access…");
    await vi.waitFor(() => expect(gateways.log()).toContain(`GET ${east}/api/dashboards/recipients`));
    await tick();
    getByRole(document.body, "button", { name: "General access" }).click();
    within(getByRole(document.body, "menu", { name: "General access" })).getByRole("menuitemradio", { name: "Everyone on the platform" }).click();
    await tick();
    Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim() === "Save")!.click();
    await vi.waitFor(() => expect(gateways.requests.find((request) => request.url === `${east}/api/dashboards/shared-id/sharing`)?.body).toEqual({ shares: [{ kind: "all", mode: "read" }] }));
    await vi.waitFor(() => expect(within(document.body).queryByRole("button", { name: "General access" })).toBeNull());
    action("East board", "Delete");
    await tick();
    confirmDelete("East board");
    await vi.waitFor(() => expect(gateways.log()).toContain(`DELETE ${east}/api/dashboards/shared-id`));
    expect(gateways.requests.filter((request) => request.method !== "GET").every((request) => request.url.startsWith(east))).toBe(true);
  });

  it("ignores a pin answer that arrives after the page moved to another gateway", async () => {
    let finish: (() => void) | undefined;
    gateways.on("PUT", `${east}/api/dashboards/shared-id/pin`, () => new Promise<FakeAnswer>((resolve) => { finish = () => resolve({ json: { ok: true, pinned: true } }); }));
    mount("/dashboards?gateway=east");
    await vi.waitFor(() => expect(text()).toContain("East board"));
    pin("East board");
    await vi.waitFor(() => expect(finish).toBeDefined());
    history.set({ value: "/dashboards?gateway=_local" });
    await vi.waitFor(() => expect(text()).toContain("Local board"));
    finish!();
    await tick();
    expect(within(container).queryByRole("heading", { name: "Pinned" })).toBeNull();
    expect(within(dashboardRow("Local board")).getByRole("button", { name: "Pin" })).toBeTruthy();
  });

  it("ignores a late delete answer after the page moved to another gateway", async () => {
    let fail: (() => void) | undefined;
    gateways.on("DELETE", `${east}/api/dashboards/shared-id`, () => new Promise((resolve) => { fail = () => resolve({ status: 403, json: { error: "forbidden" } }); }));
    mount("/dashboards?gateway=east");
    await vi.waitFor(() => expect(text()).toContain("East board"));
    action("East board", "Delete");
    await tick();
    confirmDelete("East board");
    await vi.waitFor(() => expect(fail).toBeDefined());
    history.set({ value: "/dashboards?gateway=_local" });
    await vi.waitFor(() => expect(text()).toContain("Local board"));
    action("Local board", "Delete");
    await tick();
    fail!();
    await tick();
    await tick();
    // The old answer neither shows its error in the new dialog nor closes it.
    expect(document.body.textContent).not.toContain("Dashboard request failed (403)");
    expect(document.body.textContent).toContain("Delete “Local board”?");
  });

  it("ignores the old delete error after the page returns to the same gateway", async () => {
    let fail: (() => void) | undefined;
    gateways.on("DELETE", `${east}/api/dashboards/shared-id`, () => new Promise((resolve) => { fail = () => resolve({ status: 403, json: { error: "forbidden" } }); }));
    mount("/dashboards?gateway=east");
    await vi.waitFor(() => expect(text()).toContain("East board"));
    action("East board", "Delete");
    await tick();
    confirmDelete("East board");
    await vi.waitFor(() => expect(fail).toBeDefined());
    history.set({ value: "/dashboards?gateway=_local" });
    await vi.waitFor(() => expect(text()).toContain("Local board"));
    history.set({ value: "/dashboards?gateway=east" });
    await vi.waitFor(() => expect(text()).toContain("East board"));
    action("East board", "Delete");
    await tick();
    fail!();
    await tick();
    await tick();
    // The API text of a failed delete is "Dashboard request failed (403)". The new visit shows none of it.
    expect(document.body.textContent).not.toContain("Dashboard request failed (403)");
    expect(document.body.textContent).toContain("Delete “East board”?");
  });

  it("shows a gateway failure and no rows, and never falls back to the local list", async () => {
    gateways.on("GET", `${east}/api/dashboards`, { status: 502, json: { error: "gateway_offline" } });
    mount("/dashboards?gateway=east");
    await vi.waitFor(() => expect(text()).toContain("Couldn’t load dashboards from east."));
    expect(text()).not.toContain("Local board");
    expect(gateways.requests.map((request) => request.url)).not.toContain("/api/dashboards");
  });
});

describe("schedule alerts of a remote agent", () => {
  const alert = { agentId: "assistant@east", jobId: "job-1", jobName: "Digest", pausedReason: { integration: "Google", connectPath: "/agents/assistant/extensions/google" } };

  it("shows the alerts of its own gateway, links Reconnect to the qualified agent, and resumes through the gateway", async () => {
    gateways.on("GET", `${east}/api/schedule-alerts`, { json: [alert] });
    gateways.on("PATCH", `${east}/api/schedules/${agent}/job-1`, { json: {} });
    mount("/banner/assistant%40east/east");
    createRoot(() => { void refreshScheduleAlerts("east"); });
    await vi.waitFor(() => expect(text()).toContain("Digest is paused"));
    expect(link("Reconnect")?.getAttribute("href")).toBe(`/agents/${agent}/extensions/google`);
    button("Resume")!.click();
    await vi.waitFor(() => expect(gateways.log()).toContain(`PATCH ${east}/api/schedules/${agent}/job-1`));
    expect(gateways.localConfigurationRequests()).toEqual([]);
  });

  it("ignores the old resume error after the banner returns to the same agent", async () => {
    gateways.on("GET", `${east}/api/schedule-alerts`, { json: [alert] });
    let fail: (() => void) | undefined;
    gateways.on("PATCH", `${east}/api/schedules/${agent}/job-1`, () => new Promise((resolve) => { fail = () => resolve({ status: 500, json: {} }); }));
    gateways.on("GET", "/api/schedule-alerts", { json: [] });
    mount("/banner/assistant%40east/east");
    createRoot(() => { void refreshScheduleAlerts("east"); });
    await vi.waitFor(() => expect(button("Resume")).toBeDefined());
    button("Resume")!.click();
    await vi.waitFor(() => expect(fail).toBeDefined());
    history.set({ value: "/banner/other/local" });
    await tick();
    history.set({ value: "/banner/assistant%40east/east" });
    await vi.waitFor(() => expect(button("Resume")).toBeDefined());
    fail!();
    await tick();
    await tick();
    // The API text is "Failed to update scheduled job". The new visit shows none of it, and Resume stays on.
    expect(text()).not.toContain("Failed to update scheduled job");
    expect(button("Resume")?.disabled).toBe(false);
  });

  it("does not show an alert of the local gateway for the remote agent", async () => {
    gateways.on("GET", "/api/schedule-alerts", { json: [{ ...alert, agentId: "assistant@east" }] });
    gateways.on("GET", `${east}/api/schedule-alerts`, { json: [] });
    mount("/banner/assistant%40east/east");
    createRoot(() => { void refreshScheduleAlerts(); void refreshScheduleAlerts("east"); });
    await tick();
    expect(text()).not.toContain("Digest is paused");
  });
});
