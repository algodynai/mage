// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { batch, createSignal, type Accessor, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { saveDurableMode } from "../../api/durable-mode";
import type { Requester } from "../../lib/requester";
import { createAgentJobs } from "./agent-jobs";
import { JobsPanel } from "./JobsPanel";

vi.mock("@solidjs/router", () => ({
  A: (props: { href: string; "aria-label"?: string; children?: JSX.Element }) => <a {...props} />,
  useNavigate: () => vi.fn(),
}));

const job = { id: "bank", name: "Bank sync", schedule: { cron: "0 7 * * 1,4" }, payload: {} };
const local: Requester = {
  gateway: undefined, ready: true, unknown: false, multiUser: false, localClis: false,
  enableCronMonitoring: false, isExtensionEnabled: () => true, retry: () => {},
  isStaff: false, isSuperadmin: false,
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function mount(requester: Accessor<Requester> = () => local, agent: Accessor<string> = () => "ledger") {
  const root = document.createElement("div");
  document.body.appendChild(root);
  dispose = render(() => {
    const state = createAgentJobs(agent, () => requester().gateway, requester, () => true);
    return <JobsPanel agentName="Ledger" state={state} />;
  }, root);
  return within(root);
}

const tab = (panel: ReturnType<typeof within>, name: "Active" | "Disabled") => panel.getByRole("tab", { name: new RegExp(`^${name}`) });
const names = () => [...document.querySelectorAll("strong[data-job-id]")].map((element) => element.textContent);
async function showRuns(panel: ReturnType<typeof within>, name = "Bank sync") {
  fireEvent.click(await panel.findByRole("button", { name: `Show runs of ${name}` }));
}

it("switches a job off and on by PATCH with monitoring off", async () => {
  let enabled = true;
  const patches: unknown[] = [];
  const fetchFixture = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/schedules/ledger/bank" && init?.method === "PATCH") {
      const patch = JSON.parse(String(init.body));
      patches.push(patch);
      enabled = patch.enabled;
      return Response.json({ ...job, enabled });
    }
    if (path === "/api/schedules?agent=ledger") return Response.json([{ ...job, enabled }]);
    return Response.json([], { status: 404 });
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  const control = await panel.findByRole("switch", { name: "Run Bank sync on schedule", checked: true });
  fireEvent.click(control);
  await panel.findByText("Bank sync moved to Disabled.");
  expect(panel.queryByText("Bank sync")).toBeNull();
  fireEvent.click(tab(panel, "Disabled"));
  expect(panel.queryByText("Bank sync moved to Disabled.")).toBeNull();
  fireEvent.click(panel.getByRole("switch", { name: "Run Bank sync on schedule", checked: false }));
  await panel.findByText("Bank sync is on.");
  fireEvent.click(tab(panel, "Active"));
  await panel.findByRole("switch", { name: "Run Bank sync on schedule", checked: true });
  await waitFor(() => expect(patches).toEqual([{ enabled: false }, { enabled: true }]));
  expect(fetchFixture.mock.calls.some(([path]) => String(path).endsWith("/runs"))).toBe(false);
  expect(panel.queryByRole("button", { name: /runs of/ })).toBeNull();
});

it("keeps a job on cancel and deletes it after confirmation", async () => {
  let exists = true;
  const fetchFixture = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/schedules/ledger/bank" && init?.method === "DELETE") {
      exists = false;
      return Response.json({ ok: true });
    }
    return Response.json(exists ? [job] : []);
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  const more = await panel.findByRole("button", { name: "More for Bank sync" });
  fireEvent.click(more);
  expect(panel.queryByRole("menuitem", { name: "Run history" })).toBeNull();
  expect(panel.queryByRole("menuitemradio", { name: "Runs with Mine" })).toBeNull();
  fireEvent.click(panel.getByRole("menuitem", { name: "Delete" }));
  let dialog = panel.getByRole("alertdialog", { name: "Delete “Bank sync”?" });
  expect(within(dialog).getByText(/This can't be undone/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(more));
  expect(panel.getByText("Bank sync")).toBeTruthy();

  fireEvent.click(more);
  fireEvent.click(panel.getByRole("menuitem", { name: "Delete" }));
  dialog = panel.getByRole("alertdialog", { name: "Delete “Bank sync”?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete job" }));
  await panel.findByRole("heading", { name: "No active jobs" });
  expect(panel.getByText("Create one, or ask Ledger in chat.")).toBeTruthy();
  expect(fetchFixture).toHaveBeenCalledWith("/api/schedules/ledger/bank", expect.objectContaining({ method: "DELETE" }));
});

it("switches a multi-user job between Mine and Team", async () => {
  let mode = "team";
  const fetchFixture = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/schedules/ledger/bank" && init?.method === "PATCH") {
      mode = JSON.parse(String(init.body)).credentialMode;
      return Response.json({ ...job, credentialMode: mode });
    }
    return Response.json([{ ...job, credentialMode: mode, createdByUserId: "alice" }]);
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount(() => ({ ...local, multiUser: true, isStaff: true, user: { id: "alice", role: "admin" } }));
  const more = await panel.findByRole("button", { name: "More for Bank sync" });
  expect(panel.getByText("Created by you")).toBeTruthy();
  fireEvent.click(more);
  expect(panel.getByRole("menuitemradio", { name: "Runs with Team", checked: true })).toBeTruthy();
  fireEvent.click(panel.getByRole("menuitemradio", { name: "Runs with Mine", checked: false }));
  await panel.findByText(/ · Mine$/);
  fireEvent.click(more);
  const team = await waitFor(() => {
    const option = panel.getByRole("menuitemradio", { name: "Runs with Team", checked: false });
    expect(option.getAttribute("aria-disabled")).toBeNull();
    return option;
  });
  fireEvent.click(team);
  await panel.findByText(/ · Team$/);
  expect(fetchFixture).toHaveBeenCalledWith("/api/schedules/ledger/bank", expect.objectContaining({ method: "PATCH", body: '{"credentialMode":"owner"}' }));
  expect(fetchFixture).toHaveBeenCalledWith("/api/schedules/ledger/bank", expect.objectContaining({ method: "PATCH", body: '{"credentialMode":"team"}' }));
});

it("keeps runs hidden until asked, then shows five with the ongoing run first", async () => {
  const startedAt = new Date(2025, 11, 1, 7).toISOString();
  const finishedAt = new Date(2025, 11, 1, 7, 0, 41).toISOString();
  const older = (id: string, day: number) => ({ id, status: "ok", startedAt: `2025-11-${day}T07:00:00Z`, finishedAt: `2025-11-${day}T07:02:10Z` });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/schedules/ledger/bank/runs") return Response.json({ runs: [
      older("fourth", 23), older("sixth", 21),
      { id: "failed", status: "error", startedAt, finishedAt, error: "bank unavailable\nInternal detail" },
      { id: "ongoing", status: "running", startedAt: new Date(Date.now() - 3_000).toISOString() },
      older("second", 27), older("third", 25),
    ] });
    return Response.json([job]);
  }));
  const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
  await panel.findByRole("button", { name: "Show runs of Bank sync" });
  expect(panel.queryAllByRole("link")).toHaveLength(0);
  await showRuns(panel);
  const links = panel.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual(
    ["ongoing", "failed", "second", "third", "fourth"].map((id) => `/agents/ledger/schedules/bank/runs/${id}`));
  expect(within(links[0]!).getByText("Running")).toBeTruthy();
  expect(within(links[1]!).getByText("Failed: Bank unavailable").title).toBe("bank unavailable\nInternal detail");
  expect(within(links[1]!).getByText("41s")).toBeTruthy();
  expect(within(links[2]!).getByText("2m 10s")).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Hide runs of Bank sync" }));
  expect(panel.queryAllByRole("link")).toHaveLength(0);
});

it("reads the final reply from the trace of a pinned legacy run named like a Durable run", async () => {
  const startedAt = "2025-12-01T07:00:00Z";
  const finishedAt = "2025-12-01T07:00:41Z";
  const run = { id: "pinned", status: "ok", runKind: "woke_agent", sessionId: "job:example", pinnedSession: true, startedAt, finishedAt };
  const fetchFixture = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case "/api/schedules/ledger/bank/runs/pinned/trace": return Response.json({ run, messages: [
        { role: "assistant", content: [{ type: "text", text: "Earlier reply." }] },
        { role: "assistant", content: [
          { type: "text", text: "I’ll check the sample accounts." },
          { type: "text", text: "\n7 of 8 accounts synced\nRemaining: Savings" },
        ] },
      ] });
      case "/api/schedules/ledger/bank/runs": return Response.json({ runs: [run] });
      case "/api/schedules?agent=ledger": return Response.json([job]);
      default: return Response.json({}, { status: 404 });
    }
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
  await showRuns(panel);
  const result = await panel.findByText("7 of 8 accounts synced");
  expect(result.title).toBe("7 of 8 accounts synced");
  expect(panel.queryByText("Remaining: Savings")).toBeNull();
  expect(fetchFixture.mock.calls.some(([path]) => String(path).includes("/feed?"))).toBe(false);
});

it.each([
  ["admin", undefined], ["user", undefined], ["user,admin", undefined], ["admin", "studio"], ["user", "studio"],
] as const)("routes Durable outcomes by execution-time ownership for a %s (gateway %s)", async (role, gateway) => {
  const id = gateway ? "ledger@studio" : "ledger";
  const feed = `/api/agents/${encodeURIComponent(id)}`;
  const relay = gateway ? "/api/relay/gateways/studio" : "";
  const startedAt = "2025-12-01T07:00:00Z";
  const finishedAt = "2025-12-01T07:00:41Z";
  const shared = { status: "ok", runKind: "woke_agent", startedAt, finishedAt };
  const fetchFixture = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === `${relay}/api/schedules/${encodeURIComponent(id)}/bank/runs`) return Response.json({ runs: [
      { ...shared, id: "mine", sessionId: "job:bank:one", storageOwnerId: "alice" },
      { ...shared, id: "foreign", sessionId: "job:bank:two", storageOwnerId: "bob" },
    ] });
    if (url.pathname === `${relay}/api/schedules/${encodeURIComponent(id)}/report/runs`) return Response.json({ runs: [
      { ...shared, id: "team", sessionId: "job:report:one", storageOwnerId: null },
    ] });
    if (url.pathname === `${feed}/feed` && url.searchParams.get("run") === "job:bank:one") {
      return Response.json({ items: [{ role: "assistant", text: "Narration", reply: "Mine reply\nSecond line" }], run: { name: "bank", surface: "job", startedAt: 0 } });
    }
    if (url.pathname === `${feed}/team-runs/feed` && url.searchParams.get("run") === "job:report:one") {
      return Response.json({ items: [{ role: "assistant", text: "Team reply" }] });
    }
    if (url.pathname === `${relay}/api/schedules`) return Response.json([
      { ...job, credentialMode: "team" },
      { ...job, id: "report", name: "Monthly report", credentialMode: "owner", ownerUserId: "alice" },
    ]);
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount(() => ({ ...local, enableCronMonitoring: true, multiUser: true, isStaff: role === "admin", user: { id: "alice", role }, gateway }), () => id);
  await showRuns(panel);
  await showRuns(panel, "Monthly report");
  await panel.findByText("Mine reply");
  if (role === "admin") await panel.findByText("Team reply");
  else expect(panel.queryByText("Team reply")).toBeNull();
  expect(panel.queryByText("Narration")).toBeNull();
  await waitFor(() => expect(panel.queryAllByText("Done")).toHaveLength(role === "admin" ? 1 : 2));
  expect(panel.getAllByRole("link", { name: /^Done run of/ })).toHaveLength(3);
  const outcomes = fetchFixture.mock.calls.map(([url]) => new URL(String(url), "http://localhost")).filter((url) => url.searchParams.has("run"));
  expect(outcomes.map((url) => [url.pathname, url.searchParams.get("run")]).sort()).toEqual(role === "admin"
    ? [[`${feed}/feed`, "job:bank:one"], [`${feed}/team-runs/feed`, "job:report:one"]]
    : [[`${feed}/feed`, "job:bank:one"]]);
});

it("shows no outcome when an older linked gateway answers with the Main chat", async () => {
  const run = { id: "mine", status: "ok", runKind: "woke_agent", sessionId: "job:bank:one", storageOwnerId: "alice", startedAt: "2025-12-01T07:00:00Z", finishedAt: "2025-12-01T07:00:41Z" };
  const fetchFixture = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/bank/runs")) return Response.json({ runs: [run] });
    if (url.pathname.endsWith("/feed")) return Response.json({ items: [{ role: "assistant", text: "Main chat reply" }] });
    return Response.json([{ ...job, credentialMode: "owner", ownerUserId: "alice" }]);
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount(() => ({ ...local, gateway: "studio", enableCronMonitoring: true, multiUser: true, user: { id: "alice", role: "user" } }), () => "ledger@studio");
  await showRuns(panel);
  await panel.findByText("Done");
  await waitFor(() => expect(fetchFixture.mock.calls.some(([path]) => String(path).includes("/feed?"))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(panel.queryByText("Main chat reply")).toBeNull();
});

it("shows permission refusals and keeps the job when actions fail", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/schedules/ledger/bank" && (init?.method === "PATCH" || init?.method === "DELETE")) {
      return Response.json({ error: "team_requires_admin" }, { status: 403 });
    }
    return Response.json([{ ...job, credentialMode: "team" }]);
  }));
  const panel = mount(() => ({ ...local, multiUser: true, user: { id: "alice", role: "admin" } }));
  const control = await panel.findByRole("switch", { name: "Run Bank sync on schedule" });
  fireEvent.click(control);
  await panel.findByText("Only admins can pause or resume Team jobs.");
  await waitFor(() => expect(control.getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(panel.getByRole("button", { name: "More for Bank sync" }));
  fireEvent.click(panel.getByRole("menuitem", { name: "Delete" }));
  const dialog = within(panel.getByRole("alertdialog", { name: "Delete “Bank sync”?" }));
  expect(dialog.getByText(/It's a Team job, so this removes it for everyone/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Delete job" }));
  await dialog.findByText("Only admins can delete Team jobs.");
  expect(panel.getByText("Bank sync")).toBeTruthy();
});

it("shows the saved private-items preference and pauses a foreign job's controls", async () => {
  localStorage.setItem("mage:show-private-items", "true");
  try {
    const fetchFixture = vi.fn(async () => Response.json([{
      ...job, credentialMode: "owner", ownerUserId: "bob", ownerDisplayName: "Bob", enabled: false,
      pausedReason: { kind: "credentials", integration: "Drive", at: "2026-12-27T18:00:00Z" },
    }]));
    vi.stubGlobal("fetch", fetchFixture);
    const panel = mount(() => ({ ...local, multiUser: true, isSuperadmin: true, user: { id: "alice", role: "superadmin" } }));
    const control = await panel.findByRole("switch", { name: "Run Bank sync on schedule", checked: true });
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(control.title).toBe("Only the owner can change this job");
    expect(panel.getByText("Owned by Bob")).toBeTruthy();
    expect(panel.getByText("Once Drive is reconnected, this job runs again by itself.")).toBeTruthy();
    expect(panel.queryByRole("link", { name: "Reconnect Drive" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "More for Bank sync" }));
    const restricted = [...panel.getAllByRole("menuitemradio"), panel.getByRole("menuitem", { name: "Delete" })];
    for (const item of restricted) {
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item.title).toBe("Only the owner can change this job");
      fireEvent.click(item);
    }
    expect(fetchFixture).toHaveBeenCalledTimes(1);
  } finally {
    localStorage.removeItem("mage:show-private-items");
  }
});

it("drops a pending reply when the chat switches to a different gateway and agent", async () => {
  const trace = Promise.withResolvers<Response>();
  const startedAt = "2025-12-01T07:00:00Z";
  const finishedAt = "2025-12-01T07:00:41Z";
  const run = { id: "same", status: "ok", runKind: "woke_agent", sessionId: "legacy", startedAt, finishedAt };
  const fetchFixture = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case "/api/schedules/ledger/bank/runs/same/trace": return trace.promise;
      case "/api/relay/gateways/desk/api/schedules/other/bank/runs/same/trace": return Response.json({}, { status: 404 });
      case "/api/schedules/ledger/bank/runs":
      case "/api/relay/gateways/desk/api/schedules/other/bank/runs": return Response.json({ runs: [run] });
      case "/api/relay/gateways/desk/api/schedules?agent=other": return Response.json([{ ...job, name: "Desk sync" }]);
      default: return Response.json([job]);
    }
  });
  vi.stubGlobal("fetch", fetchFixture);
  const [agent, setAgent] = createSignal("ledger");
  const [gateway, setGateway] = createSignal<string>();
  const panel = mount(() => ({ ...local, gateway: gateway(), enableCronMonitoring: true }), agent);
  await showRuns(panel);
  await waitFor(() => expect(fetchFixture).toHaveBeenCalledWith("/api/schedules/ledger/bank/runs/same/trace", expect.anything()));
  batch(() => { setAgent("other"); setGateway("desk"); });
  await showRuns(panel, "Desk sync");
  await panel.findByRole("link", { name: /^Done run of Desk sync/ });
  trace.resolve(Response.json({ run, messages: [{ role: "assistant", content: [{ type: "text", text: "Old private reply" }] }] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(panel.queryByText("Old private reply")).toBeNull();
  expect(panel.queryByText("Bank sync")).toBeNull();
  expect(fetchFixture).toHaveBeenCalledWith("/api/relay/gateways/desk/api/schedules/other/bank/runs/same/trace", expect.anything());
});

it.each([403, 404])("keeps Done and avoids rereading an unavailable reply (%s)", async (status) => {
  const startedAt = "2025-12-01T07:00:00Z";
  const finishedAt = "2025-12-01T07:00:41Z";
  const shared = { status: "ok", sessionId: "legacy", startedAt, finishedAt };
  const fetchFixture = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case "/api/schedules/ledger/bank/runs": return Response.json({ runs: [
        { ...shared, id: "agent", runKind: "woke_agent" },
        { ...shared, id: "quiet", runKind: "silent_tick" },
        { ...shared, id: "script", runKind: "script_only" },
      ] });
      case "/api/schedules?agent=ledger": return Response.json([{ ...job, state: { lastRunAtMs: Date.now() } }]);
      default: return Response.json({}, { status });
    }
  });
  vi.stubGlobal("fetch", fetchFixture);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
    await showRuns(panel);
    await panel.findAllByText("Done");
    await vi.advanceTimersByTimeAsync(4_000);
    const requests = fetchFixture.mock.calls.map(([url]) => url);
    expect(requests.filter((url) => url === "/api/schedules/ledger/bank/runs").length).toBeGreaterThan(1);
    expect(requests.filter((url) => String(url).endsWith("/trace"))).toEqual(["/api/schedules/ledger/bank/runs/agent/trace"]);
    expect(panel.getAllByText("Done")).toHaveLength(3);
    expect(panel.queryByRole("alert")).toBeNull();
  } finally {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  }
});

it("recovers from a failed list request using Try again", async () => {
  const first = Promise.withResolvers<Response>();
  const fetchFixture = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(Response.json([job]));
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  expect(panel.getByRole("status").textContent).toBe("Loading scheduled jobs…");
  first.resolve(Response.json({}, { status: 503 }));
  const retry = await panel.findByRole("button", { name: "Try again" });
  expect(panel.getByRole("alert").textContent).toContain("Failed to fetch scheduled jobs");
  fireEvent.click(retry);
  await panel.findByText("Bank sync");
  expect(panel.queryByRole("alert")).toBeNull();
});

it("removes private jobs immediately when the same chat changes to a member", async () => {
  localStorage.setItem("mage:show-private-items", "true");
  const memberJobs = Promise.withResolvers<Response>();
  const fetchFixture = vi.fn()
    .mockResolvedValueOnce(Response.json([{ ...job, credentialMode: "owner", ownerUserId: "bob" }]))
    .mockReturnValueOnce(memberJobs.promise);
  vi.stubGlobal("fetch", fetchFixture);
  const [viewer, setViewer] = createSignal<Requester>({
    ...local, multiUser: true, isSuperadmin: true, isStaff: true, user: { id: "alice", role: "superadmin" },
  });
  const panel = mount(viewer);
  try {
    await panel.findByText("Bank sync");
    expect(panel.queryByRole("button", { name: "Run Bank sync now" })).toBeNull();
    setViewer({ ...local, multiUser: true, user: { id: "member", role: "user" } });
    expect(panel.queryByText("Bank sync")).toBeNull();
    memberJobs.resolve(Response.json([{ ...job, name: "Team rollup", credentialMode: "team" }]));
    await panel.findByText("Team rollup");
    expect(panel.getByRole("button", { name: "Run Team rollup now" })).toBeTruthy();
    expect(fetchFixture).toHaveBeenCalledTimes(2);
  } finally {
    localStorage.removeItem("mage:show-private-items");
  }
});

it("shows Done without substituting earlier narration for an empty final reply", async () => {
  const startedAt = "2025-12-01T07:00:00Z";
  const finishedAt = "2025-12-01T07:00:41Z";
  const shared = { status: "ok", runKind: "woke_agent", startedAt, finishedAt };
  const fetchFixture = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/schedules/ledger/bank/runs") return Response.json({ runs: [
      { ...shared, id: "legacy", sessionId: "session" },
      { ...shared, id: "durable", sessionId: "job:bank:one" },
    ] });
    if (url.endsWith("/trace")) return Response.json({ messages: [
      { role: "assistant", content: [{ type: "text", text: "Legacy narration" }, { type: "text", text: " " }] },
    ] });
    if (url.includes("/feed?")) return Response.json({ items: [
      { role: "assistant", text: "Durable narration" },
      { role: "assistant", text: "Draft", reply: " " },
    ] });
    return Response.json([job]);
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
  await showRuns(panel);
  await panel.findAllByText("Done");
  expect(fetchFixture).toHaveBeenCalledWith("/api/schedules/ledger/bank/runs/legacy/trace", expect.anything());
  expect(fetchFixture).toHaveBeenCalledWith("/api/agents/ledger/feed?run=job%3Abank%3Aone&limit=50", expect.anything());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(panel.queryByText("Legacy narration")).toBeNull();
  expect(panel.queryByText("Durable narration")).toBeNull();
});

it("starts a paused job once and waits for the refresh before releasing Run now", async () => {
  let listReads = 0;
  let replyToRun!: (response: Response) => void;
  let replyToRefresh!: (response: Response) => void;
  const fetchFixture = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/schedules/ledger/bank/run" && init?.method === "POST") {
      return new Promise<Response>((resolve) => { replyToRun = resolve; });
    }
    if (++listReads === 1) return Promise.resolve(Response.json([{ ...job, enabled: false }]));
    return new Promise<Response>((resolve) => { replyToRefresh = resolve; });
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  await panel.findByRole("heading", { name: "No active jobs" });
  fireEvent.click(tab(panel, "Disabled"));
  const play = await panel.findByRole<HTMLButtonElement>("button", { name: "Run Bank sync now" });
  expect(play.disabled).toBe(false);
  fireEvent.click(play);
  fireEvent.click(play);
  expect(play.disabled).toBe(true);
  expect(play.getAttribute("aria-busy")).toBe("true");
  expect(fetchFixture.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  replyToRun(Response.json({ status: "accepted" }, { status: 202 }));
  await waitFor(() => expect(replyToRefresh).toBeDefined());
  expect(play.disabled).toBe(true);
  replyToRefresh(Response.json([{ ...job, enabled: false, state: { runningForMs: 0 } }]));
  await waitFor(() => expect(play.getAttribute("aria-busy")).toBe("false"));
  expect(play.disabled).toBe(true);
  expect(panel.getByRole("status").textContent).toBe("Started Bank sync.");
});

it("creates a daily job from the empty panel and focuses the new job", async () => {
  const created = { ...job, id: "brief", name: "Morning brief" };
  let saved = false;
  const fetchFixture = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/schedules" && init?.method === "POST") {
      saved = true;
      return Response.json(created, { status: 201 });
    }
    return Response.json(saved ? [created] : []);
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  const newJob = await panel.findByRole("button", { name: "New job" });
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValueOnce({
    ...Intl.DateTimeFormat().resolvedOptions(), timeZone: "Europe/Paris",
  });
  fireEvent.click(newJob);
  vi.restoreAllMocks();
  fireEvent.input(panel.getByLabelText("Name"), { target: { value: "  Morning brief  " } });
  fireEvent.input(panel.getByLabelText("Prompt"), { target: { value: "  Summarize updates  " } });
  expect(panel.queryByRole("button", { name: "Runs with" })).toBeNull();
  fireEvent.click(panel.getByRole("button", { name: "Create job" }));
  const title = await panel.findByText("Morning brief");
  expect(panel.queryByLabelText("Prompt")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(title));
  const request = fetchFixture.mock.calls.find(([, init]) => init?.method === "POST");
  expect(request?.[0]).toBe("/api/schedules");
  expect(JSON.parse(String(request?.[1]?.body))).toEqual({
    agentId: "ledger", name: "Morning brief", payload: { message: "Summarize updates" },
    schedule: { cron: "0 9 * * *", tz: "Europe/Paris" },
  });
});

function choose(panel: ReturnType<typeof within>, field: string, option: string) {
  fireEvent.click(panel.getByRole("button", { name: field }));
  fireEvent.click(panel.getByRole("option", { name: option }));
}

it.each([
  { repeat: "Every weekday", cron: "30 7 * * 1-5" },
  { repeat: "Every week", option: ["Day", "Monday"], cron: "30 7 * * 1", preview: /^Monday at .*\(.+\)$/ },
  { repeat: "Every month", option: ["Day of month", "19"], cron: "30 7 19 * *" },
  { repeat: "Custom", cron: "H 23 * * 1-5", preview: /^No preview for this schedule/ },
])("sends the selected $repeat schedule and keeps the inputs on rejection", async ({ repeat, option, cron, preview }) => {
  const fetchFixture = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
    ? Response.json({ error: "Internal parser detail" }, { status: 404 }) : Response.json([]));
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  fireEvent.click(await panel.findByRole("button", { name: "New job" }));
  fireEvent.input(panel.getByLabelText("Name"), { target: { value: "Sample brief" } });
  fireEvent.input(panel.getByLabelText("Prompt"), { target: { value: "Summarize updates" } });
  choose(panel, "Repeat", repeat);
  if (option) choose(panel, option[0]!, option[1]!);
  if (repeat === "Custom") fireEvent.input(panel.getByLabelText("Cron"), { target: { value: "H 23 * * 1-5" } });
  else fireEvent.input(panel.getByLabelText("Time"), { target: { value: "07:30" } });
  if (preview) expect(panel.getByText(preview)).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Create job" }));
  expect((await panel.findByRole("alert")).textContent).toBe("Could not create the job. Check its schedule.");
  expect(panel.getByLabelText<HTMLInputElement>("Name").value).toBe("Sample brief");
  expect(panel.getByLabelText<HTMLTextAreaElement>("Prompt").value).toBe("Summarize updates");
  const post = fetchFixture.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body)).schedule).toEqual({ cron, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
  expect(fetchFixture.mock.calls.filter(([url]) => url === "/api/schedules?agent=ledger").length).toBeGreaterThan(1);
});

it("blocks a past one-off and sends a future one-off as a local time converted to ISO", async () => {
  const fetchFixture = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
    ? Response.json({ ...job, name: "One-off" }, { status: 201 }) : Response.json([]));
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  fireEvent.click(await panel.findByRole("button", { name: "New job" }));
  fireEvent.input(panel.getByLabelText("Name"), { target: { value: "One-off" } });
  fireEvent.input(panel.getByLabelText("Prompt"), { target: { value: "Leave a reminder" } });
  choose(panel, "Repeat", "Once");
  const date = panel.getByLabelText("Date");
  fireEvent.input(date, { target: { value: "2001-02-03" } });
  const create = panel.getByRole<HTMLButtonElement>("button", { name: "Create job" });
  expect(create.disabled).toBe(true);
  expect(panel.getByText("Pick a time in the future.")).toBeTruthy();
  fireEvent.input(date, { target: { value: "2099-12-03" } });
  fireEvent.input(panel.getByLabelText("Time"), { target: { value: "07:10" } });
  expect(create.disabled).toBe(false);
  fireEvent.click(create);
  await waitFor(() => expect(panel.queryByLabelText("Prompt")).toBeNull());
  const post = fetchFixture.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body)).schedule).toEqual({ runAt: new Date(2099, 11, 3, 7, 10).toISOString() });
});

it.each([
  { id: "alice", change: false, credentialMode: "owner" },
  { id: "alice", change: true, credentialMode: "team" },
  { id: undefined, change: false, credentialMode: "team" },
])("sends $credentialMode for linked gateway requester $id (changes selection=$change)", async ({ id, change, credentialMode }) => {
  const fetchFixture = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
    ? Response.json(job, { status: 201 }) : Response.json([]));
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount(() => ({ ...local, gateway: "remote", multiUser: true, user: id ? { id } : undefined }));
  fireEvent.click(await panel.findByRole("button", { name: "New job" }));
  const runsWith = panel.getByRole("button", { name: "Runs with" });
  expect(runsWith.textContent).toContain(id ? "Mine" : "Team");
  if (change) choose(panel, "Runs with", "Team");
  if (!id) {
    fireEvent.click(runsWith);
    expect(panel.getByRole<HTMLButtonElement>("option", { name: "Mine" }).disabled).toBe(true);
    fireEvent.click(panel.getByRole("option", { name: "Team" }));
  }
  fireEvent.input(panel.getByLabelText("Name"), { target: { value: "Sample job" } });
  fireEvent.input(panel.getByLabelText("Prompt"), { target: { value: "Summarize updates" } });
  fireEvent.click(panel.getByRole("button", { name: "Create job" }));
  await waitFor(() => expect(panel.queryByLabelText("Prompt")).toBeNull());
  const post = fetchFixture.mock.calls.find(([, init]) => init?.method === "POST");
  expect(post?.[0]).toBe("/api/relay/gateways/remote/api/schedules");
  expect(JSON.parse(String(post?.[1]?.body)).credentialMode).toBe(credentialMode);
});

it.each([
  { status: 409, message: "Bank sync is already running." },
  { status: 403, message: "Could not start this job. It belongs to another user or no longer exists." },
])("refreshes the jobs and reports a $status from Run now", async ({ status, message }) => {
  let sent = false;
  const fetchFixture = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent = true;
      return Response.json({}, { status });
    }
    return Response.json(sent && status === 403 ? [] : [job]);
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  fireEvent.click(await panel.findByRole("button", { name: "Run Bank sync now" }));
  expect((await panel.findByRole("alert")).textContent).toBe(message);
  await waitFor(() => expect(fetchFixture.mock.calls.filter(([url]) => url === "/api/schedules?agent=ledger")).toHaveLength(2));
  if (status === 403) await waitFor(() => expect(panel.queryByText("Bank sync")).toBeNull());
});

it.each(["create", "run"] as const)("ignores a late %s result after changing gateway and agent", async (action) => {
  const post = Promise.withResolvers<Response>();
  const fetchFixture = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") return post.promise;
    return Response.json(String(input).endsWith("ledger") ? [job] : [{ ...job, name: "Second job" }]);
  });
  vi.stubGlobal("fetch", fetchFixture);
  const [agent, setAgent] = createSignal("ledger");
  const [viewer, setViewer] = createSignal(local);
  const panel = mount(viewer, agent);
  await panel.findByText("Bank sync");
  if (action === "create") {
    fireEvent.click(panel.getByRole("button", { name: "New job" }));
    fireEvent.input(panel.getByLabelText("Name"), { target: { value: "Old job" } });
    fireEvent.input(panel.getByLabelText("Prompt"), { target: { value: "Summarize updates" } });
    fireEvent.click(panel.getByRole("button", { name: "Create job" }));
  } else fireEvent.click(panel.getByRole("button", { name: "Run Bank sync now" }));
  expect(fetchFixture.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  batch(() => {
    setAgent("other");
    setViewer({ ...local, gateway: "desk" });
  });
  await panel.findByText("Second job");
  const count = fetchFixture.mock.calls.length;
  post.resolve(action === "create" ? Response.json({ ...job, name: "Old job" }, { status: 201 })
    : Response.json({ status: "accepted" }, { status: 202 }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetchFixture.mock.calls).toHaveLength(count);
  expect(panel.queryByText("Old job")).toBeNull();
  expect(panel.queryByText("Started Bank sync.")).toBeNull();
});

it("hides private Run now without a confirmed owner and hides all mutations when context fails", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([{ ...job, ownerUserId: "alice", credentialMode: "owner" }])));
  const [requester, setRequester] = createSignal<Requester>({ ...local, gateway: "desk", multiUser: true });
  const panel = mount(requester);
  await panel.findByText("Bank sync");
  expect(panel.queryByRole("button", { name: "Run Bank sync now" })).toBeNull();
  expect(panel.getByRole("button", { name: "New job" })).toBeTruthy();
  setRequester({ ...requester(), unknown: true });
  expect(panel.queryByRole("button", { name: "New job" })).toBeNull();
  expect(panel.queryByRole("button", { name: "Run Bank sync now" })).toBeNull();
});

it("keeps Run now disabled until the newest overlapping list refresh is applied", async () => {
  const other = { ...job, id: "brief", name: "Team brief" };
  const first = Promise.withResolvers<Response>();
  const newest = Promise.withResolvers<Response>();
  let listReads = 0;
  const fetchFixture = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") return Response.json({ status: "accepted" }, { status: 202 });
    if (++listReads === 1) return Response.json([job, other]);
    return listReads === 2 ? first.promise : newest.promise;
  });
  vi.stubGlobal("fetch", fetchFixture);
  const panel = mount();
  const firstPlay = await panel.findByRole<HTMLButtonElement>("button", { name: "Run Bank sync now" });
  fireEvent.click(firstPlay);
  await waitFor(() => expect(listReads).toBe(2));
  fireEvent.click(panel.getByRole("button", { name: "Run Team brief now" }));
  await waitFor(() => expect(listReads).toBe(3));
  first.resolve(Response.json([{ ...job, state: { runningForMs: 0 } }, other]));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(firstPlay.disabled).toBe(true);
  expect(firstPlay.getAttribute("aria-busy")).toBe("true");
  newest.resolve(Response.json([job, other].map((item) => ({ ...item, state: { runningForMs: 0 } }))));
  await waitFor(() => expect(firstPlay.getAttribute("aria-busy")).toBe("false"));
  expect(firstPlay.disabled).toBe(true);
});

const foreignJob = { id: "vat", name: "VAT reminder", schedule: { cron: "0 9 1 * *" }, payload: {}, credentialMode: "owner", ownerUserId: "bob", ownerDisplayName: "Bob", enabled: true };
const admin = (): Requester => ({ ...local, multiUser: true, isSuperadmin: true, isStaff: true, user: { id: "alice", role: "superadmin" } });

it("lets a superadmin reveal other users' private jobs with the eye, even when no job is visible", async () => {
  localStorage.removeItem("mage:show-private-items");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([foreignJob])));
  const panel = mount(admin);
  const eye = await panel.findByRole("button", { name: "Show other users’ private items" });
  expect(eye.getAttribute("aria-pressed")).toBe("false");
  expect(panel.queryByText("VAT reminder")).toBeNull();
  await panel.findByRole("heading", { name: "No active jobs" });
  fireEvent.click(eye);
  expect(eye.getAttribute("aria-pressed")).toBe("true");
  expect(tab(panel, "Active").textContent).toBe("Active1");
  expect(panel.getByText("VAT reminder")).toBeTruthy();
  expect(panel.getByText("Owned by Bob")).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Run VAT reminder now" })).toBeNull();
  // The eye sits before New job.
  const order = [...panel.getByRole("button", { name: "New job" }).parentElement!.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent);
  expect(order).toEqual(["Show other users’ private items", "New job"]);
  fireEvent.click(eye);
  await waitFor(() => expect(panel.queryByText("VAT reminder")).toBeNull());
  localStorage.removeItem("mage:show-private-items");
});

it("gives a member no eye", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([job])));
  const panel = mount(() => ({ ...local, multiUser: true, user: { id: "alice", role: "member" } }));
  await panel.findByText("Bank sync");
  expect(panel.queryByRole("button", { name: "Show other users’ private items" })).toBeNull();
});

const at = (day: number, hour = 7) => new Date(2026, 11, day, hour).getTime();
const cron = { cron: "0 7 * * *" };
const sample = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, schedule: cron, payload: { message: `Do ${name}` }, ...more });

it("opens on Active and keeps switched-off jobs under Disabled, newest last run first", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([
    sample("late", "Late report", { state: { nextRunAtMs: at(29, 18) } }),
    sample("never", "Never ran", { enabled: false }),
    sample("old", "Old digest", { enabled: false, state: { lastRunAtMs: new Date(2026, 10, 2, 7).getTime() } }),
    sample("script", "Log summary", { enabled: false, payload: { script: "scripts/error-log-summary.sh" }, state: { lastRunAtMs: new Date(2026, 10, 26, 7).getTime() } }),
    sample("soon", "Soon report", { state: { nextRunAtMs: at(29, 8) } }),
  ])));
  const panel = mount();
  await panel.findByText("Soon report");
  expect(names()).toEqual(["Soon report", "Late report"]);
  expect(tab(panel, "Active").textContent).toBe("Active2");
  expect(tab(panel, "Disabled").textContent).toBe("Disabled3");
  fireEvent.click(tab(panel, "Disabled"));
  expect(names()).toEqual(["Log summary", "Old digest", "Never ran"]);
  expect(panel.getByText(/^Last run Thu 26 Nov · Every day at/)).toBeTruthy();
  expect(panel.getByText("Runs scripts/error-log-summary.sh")).toBeTruthy();
  expect(panel.getByText("Do Old digest")).toBeTruthy();
});

it.each([
  { gateway: undefined, agent: "ledger", href: "/agents/ledger/connections/google" },
  { gateway: "desk", agent: "ledger@desk", href: "/agents/ledger%40desk/connections/google" },
])("puts paused jobs, then failed jobs, on top with the reason and the fix (gateway $gateway)", async ({ gateway, agent, href }) => {
  const failedRun = { id: "bad", status: "error", startedAt: new Date(at(28)).toISOString(), finishedAt: new Date(at(28)).toISOString(), error: "Job timed out after 1800000ms" };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/feedback/runs")) return Response.json({ runs: [failedRun] });
    if (url.endsWith("/runs")) return Response.json({ runs: [] });
    return Response.json([
      sample("ok", "Backup check", { state: { nextRunAtMs: at(28, 9), lastStatus: "ok" } }),
      sample("feedback", "Feedback digest", { state: { nextRunAtMs: at(29), lastStatus: "error", lastRunAtMs: at(28), lastError: "Job timed out after 1800000ms" } }),
      sample("calendar", "Calendar prep", { enabled: false, pausedReason: { kind: "credentials", integration: "Google", connectPath: "/agents/ledger/connections/google", at: new Date(at(27, 18)).toISOString() } }),
      sample("off", "Switched off", { enabled: false, state: { lastStatus: "error", lastRunAtMs: at(20) } }),
    ]);
  }));
  const panel = mount(() => ({ ...local, gateway, enableCronMonitoring: true }), () => agent);
  await panel.findByRole("heading", { name: "2 jobs need attention" });
  expect(names()).toEqual(["Calendar prep", "Feedback digest", "Backup check"]);
  expect(panel.getByRole("link", { name: "Reconnect Google" }).getAttribute("href")).toBe(href);
  expect(panel.getByRole("switch", { name: "Run Calendar prep on schedule", checked: true })).toBeTruthy();
  expect(panel.getByText(/^Paused Sun 27 Dec, /)).toBeTruthy();
  expect(panel.getByText(/^Failed Mon 28 Dec, /)).toBeTruthy();
  expect(panel.getByText("Stopped after 30 minutes, the time limit for this job.")).toBeTruthy();
  expect(await panel.findByRole("button", { name: "Open failed run" })).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Run Feedback digest now" })).toBeNull();
  expect(panel.getByRole("button", { name: "Run Backup check now" })).toBeTruthy();
});

it("runs a failed job again and says that it works, with the focus on the job", async () => {
  let state: Record<string, unknown> = { lastStatus: "error", lastRunAtMs: at(28), lastError: "bank unavailable" };
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      state = { ...state, runningForMs: 0 };
      return Response.json({}, { status: 202 });
    }
    return Response.json([sample("bank", "Bank sync", { state })]);
  }));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const panel = mount();
    await panel.findByText("Bank unavailable");
    const again = panel.getByRole("button", { name: "Run again" });
    again.focus();
    fireEvent.click(again);
    await panel.findByRole("button", { name: "Running…" });
    state = { lastStatus: "ok", lastRunAtMs: at(28, 8) };
    await vi.advanceTimersByTimeAsync(2_000);
    await panel.findByText("Bank sync works again.");
    expect(panel.queryByRole("heading", { name: /need/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(panel.getByText("Bank sync")));
  } finally {
    vi.useRealTimers();
  }
});

it("keeps each row in its place while next-run times update", async () => {
  let first = at(28, 8);
  let second = at(28, 9);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([
    sample("a", "Minute gate", { state: { nextRunAtMs: first } }),
    sample("b", "Merge gate", { state: { nextRunAtMs: second } }),
  ])));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const panel = mount();
    await panel.findByText("Minute gate");
    expect(names()).toEqual(["Minute gate", "Merge gate"]);
    first = at(28, 11);
    second = at(28, 10);
    await vi.advanceTimersByTimeAsync(2_000);
    await panel.findByText(/11:00/);
    expect(names()).toEqual(["Minute gate", "Merge gate"]);
    fireEvent.click(tab(panel, "Disabled"));
    fireEvent.click(tab(panel, "Active"));
    expect(names()).toEqual(["Merge gate", "Minute gate"]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { start: true, from: "Active", notice: "Bank sync moved to Disabled.", patches: [{ enabled: false }, { enabled: true }] },
  { start: false, from: "Disabled", notice: "Bank sync is on.", patches: [{ enabled: true }, { enabled: false }] },
] as const)("puts a job back with Undo after a switch on the $from tab", async ({ start, from, notice, patches }) => {
  let enabled: boolean = start;
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const patch = JSON.parse(String(init.body));
      sent.push(patch);
      enabled = patch.enabled;
      return Response.json({});
    }
    return Response.json([{ ...job, enabled }]);
  }));
  const panel = mount();
  await panel.findByRole("tab", { name: /^Active/ });
  fireEvent.click(tab(panel, from));
  fireEvent.click(await panel.findByRole("switch", { name: "Run Bank sync on schedule" }));
  await panel.findByText(notice);
  const undo = panel.getByRole("button", { name: "Undo" });
  await waitFor(() => expect(document.activeElement).toBe(undo));
  expect(panel.queryByText("Bank sync")).toBeNull();
  fireEvent.click(undo);
  await panel.findByText("Bank sync");
  expect(panel.queryByText(notice)).toBeNull();
  expect(sent).toEqual(patches);
});

it("does not start a finished one-time job from its switch", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ ...job, enabled: false, schedule: { runAt: "2020-01-01T07:00:00Z" } }])));
  const panel = mount();
  await panel.findByRole("heading", { name: "No active jobs" });
  fireEvent.click(panel.getByRole("button", { name: "See 1 disabled job" }));
  const control = panel.getByRole("switch", { name: "Run Bank sync on schedule" });
  expect(control.hasAttribute("disabled")).toBe(true);
  expect(control.title).toBe("This job ran once. Use Run now to run it again.");
  expect(panel.getByRole("button", { name: "Run Bank sync now" })).toBeTruthy();
});

it("says that a job works again after a quiet success, and shows a resumed failure as past", async () => {
  const failed = { id: "bad", status: "error", startedAt: new Date(at(28)).toISOString(), finishedAt: new Date(at(28)).toISOString(), error: "Script failed (exit 2)" };
  const done = { id: "good", status: "ok", startedAt: new Date(at(27)).toISOString(), finishedAt: new Date(at(27)).toISOString() };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/runs")
    ? Response.json({ runs: [failed, done] })
    : Response.json([{ ...job, state: { lastStatus: "ok", lastRunAtMs: at(28, 12) } }])));
  const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
  await showRuns(panel);
  const group = within(panel.getByRole("group", { name: "Last runs of Bank sync" }));
  expect(group.getByText("Working again")).toBeTruthy();
  expect(group.getByText("Script failed (exit 2)")).toBeTruthy();
  expect(group.getAllByRole("link")).toHaveLength(2);
  expect(panel.queryByRole("heading", { name: /need/ })).toBeNull();
});

it("does not say that a job works again when it is switched off after a failed retry", async () => {
  let enabled = true;
  let lastRunAtMs = at(28);
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") { lastRunAtMs = at(28, 8); return Response.json({}, { status: 202 }); }
    if (init?.method === "PATCH") { enabled = false; return Response.json({}); }
    return Response.json([{ ...job, enabled, state: { lastStatus: "error", lastRunAtMs, lastError: "bank unavailable" } }]);
  }));
  const panel = mount();
  fireEvent.click(await panel.findByRole("button", { name: "Run again" }));
  await panel.findByText(/^Failed Mon 28 Dec, .*0?8:00/);
  fireEvent.click(panel.getByRole("switch", { name: "Run Bank sync on schedule" }));
  await panel.findByText("Bank sync moved to Disabled.");
  expect(panel.queryByText("Bank sync works again.")).toBeNull();
});

it("clears a failure of an older linked gateway when a later stored run succeeds", async () => {
  const run = (id: string, status: string, day: number) => ({ id, status, startedAt: new Date(at(day)).toISOString(), finishedAt: new Date(at(day)).toISOString() });
  let runs = [run("bad", "error", 27)];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/runs") ? Response.json({ runs }) : Response.json([job])));
  const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
  await panel.findByRole("heading", { name: "1 job needs attention" });
  runs = [run("good", "ok", 28), ...runs];
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(panel.queryByRole("heading", { name: /need/ })).toBeNull(), { timeout: 1_500 });
});

it("keeps a paused job in its place in the section when its next run changes", async () => {
  let first = at(28, 8);
  const paused = (id: string, name: string, next: number) => sample(id, name, { enabled: false, state: { nextRunAtMs: next },
    pausedReason: { kind: "credentials", integration: "Google", at: new Date(at(27)).toISOString() } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([paused("a", "Calendar prep", first), paused("b", "Mail digest", at(28, 9))])));
  const panel = mount();
  await panel.findByText("Calendar prep");
  first = at(28, 11);
  window.dispatchEvent(new Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(names()).toEqual(["Calendar prep", "Mail digest"]);
});

it("leaves a reconnected job out of the section and keeps its old failure in the runs", async () => {
  const failed = { id: "bad", status: "error", startedAt: new Date(at(28)).toISOString(), finishedAt: new Date(at(28)).toISOString(), error: "Google refused the sign-in" };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/runs")
    ? Response.json({ runs: [failed] }) : Response.json([{ ...job, state: { lastRunAtMs: at(28) } }])));
  const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
  await showRuns(panel);
  expect(panel.getByText("Failed: Google refused the sign-in")).toBeTruthy();
  expect(panel.queryByRole("heading", { name: /need/ })).toBeNull();
});

it("finds a new failure of an older linked gateway, and does not call an interrupted retry a success", async () => {
  const run = (id: string, status: string, day: number) => ({ id, status, startedAt: new Date(at(day)).toISOString(), finishedAt: new Date(at(day)).toISOString() });
  let runs = [run("good", "ok", 26)];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      runs = [run("cut", "interrupted", 28), ...runs];
      return Response.json({}, { status: 202 });
    }
    return String(input).endsWith("/runs") ? Response.json({ runs }) : Response.json([job]);
  }));
  const panel = mount(() => ({ ...local, enableCronMonitoring: true }));
  await panel.findByRole("button", { name: "Show runs of Bank sync" });
  runs = [run("bad", "error", 27), ...runs];
  window.dispatchEvent(new Event("focus"));
  fireEvent.click(await panel.findByRole("button", { name: "Run again" }, { timeout: 1_500 }));
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(panel.queryByRole("heading", { name: /need/ })).toBeNull(), { timeout: 1_500 });
  expect(panel.queryByText("Bank sync works again.")).toBeNull();
});

it("says an hourly step in short words", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ ...job, schedule: { cron: "0 */4 * * *" } }])));
  const panel = mount();
  expect(await panel.findByText("Every 4 hours")).toBeTruthy();
});

it("starts a monthly schedule with the day", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ ...job, schedule: { cron: "0 9 1 * *" } }])));
  const panel = mount();
  expect(await panel.findByText(/^Day 1 of the month at (09:00 AM|09:00)$/)).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "More for Bank sync" }));
  fireEvent.click(panel.getByRole("menuitem", { name: "Delete" }));
  expect(panel.getByText(/will stop running it on day 1 of the month at (09:00 AM|09:00)\./)).toBeTruthy();
});

it("keeps the preposition of a last-day schedule", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ ...job, schedule: { cron: "0 9 L * *" } }])));
  const panel = mount();
  expect(await panel.findByText(/^On the last day of the month at (09:00 AM|09:00)$/)).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "More for Bank sync" }));
  fireEvent.click(panel.getByRole("menuitem", { name: "Delete" }));
  expect(panel.getByText(/will stop running it on the last day of the month at (09:00 AM|09:00)\./)).toBeTruthy();
});

const soon = Date.now() + 3_600_000;
const on = (id: string, name: string, more: object = {}) =>
  ({ id, name, schedule: { cron: "0 7 * * *" }, payload: {}, state: { nextRunAtMs: soon }, ...more });
const off = (id: string, name: string) => on(id, name, { enabled: false, state: {} });
const searchBox = (panel: ReturnType<typeof within>) =>
  panel.findByRole("searchbox", { name: "Search Ledger’s jobs by name" }) as Promise<HTMLInputElement>;
const type = (input: HTMLInputElement, value: string) => fireEvent.input(input, { target: { value } });
const marks = () => [...document.querySelectorAll("strong[data-job-id] mark")].map((element) => element.textContent);
const stubJobs = (jobs: () => object[]) => vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) =>
  String(input).startsWith("/api/schedules?agent=") ? Response.json(jobs()) : Response.json({ runs: [] })));

it("filters both tabs by job name, counts the matches and marks them in the usual order", async () => {
  const later = { state: { nextRunAtMs: soon + 3_600_000 } };
  stubJobs(() => [on("a", "Meeting Notes to issues", later), on("b", "Release note draft"), on("c", "Bank sync"), off("d", "Old notes")]);
  const panel = mount();
  const input = await searchBox(panel);
  expect(input.placeholder).toBe("Search 4 jobs");
  type(input, "  NOTE ");
  expect(names()).toEqual(["Release note draft", "Meeting Notes to issues"]);
  expect(marks()).toEqual(["note", "Note"]);
  expect(tab(panel, "Active").textContent).toBe("Active2");
  expect(tab(panel, "Disabled").textContent).toBe("Disabled1");
  expect(panel.getByText("2 active and 1 disabled jobs match")).toBeTruthy();
  fireEvent.click(tab(panel, "Disabled"));
  expect(input.value).toBe("  NOTE ");
  expect(names()).toEqual(["Old notes"]);
  type(input, "   ");
  expect(names()).toEqual(["Old notes"]);
  expect(tab(panel, "Active").textContent).toBe("Active3");
  expect(panel.queryByText(/jobs match/)).toBeNull();
});

it("points to the other tab when only it has matches, and offers Clear search when no job matches", async () => {
  stubJobs(() => [on("a", "Onboarding check-in"), on("b", "Bank sync"), off("c", "Old notes"), off("d", "Older notes")]);
  const panel = mount();
  const input = await searchBox(panel);
  type(input, "notes");
  expect(panel.getByRole("heading", { name: "No active job matches “notes”" })).toBeTruthy();
  expect(panel.getByText("2 jobs match in Disabled.")).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Show them in Disabled" }));
  expect(names().sort()).toEqual(["Old notes", "Older notes"]);
  expect(document.activeElement).toBe(tab(panel, "Disabled"));
  type(input, "onboarding ");
  expect(panel.getByRole("heading", { name: "No disabled job matches “onboarding”" })).toBeTruthy();
  expect(panel.getByText("1 job matches in Active.")).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Show it in Active" }));
  expect(names()).toEqual(["Onboarding check-in"]);
  expect(document.activeElement).toBe(tab(panel, "Active"));
  type(input, "Invoice");
  expect(panel.getByRole("heading", { name: "No job matches “Invoice”" })).toBeTruthy();
  expect(panel.getByText("Search looks at job names, in Active and Disabled.")).toBeTruthy();
  expect(panel.queryByRole("heading", { name: "No active jobs" })).toBeNull();
  fireEvent.click(panel.getByText("Clear search"));
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  expect(names()).toEqual(["Bank sync", "Onboarding check-in"]);
});

it("filters the attention section and says how many jobs it hides", async () => {
  const failed = (id: string, name: string) => on(id, name, { state: { lastStatus: "error" } });
  stubJobs(() => [failed("a", "Customer feedback digest"), failed("b", "Calendar sync"), on("c", "Backup check")]);
  const panel = mount();
  const input = await searchBox(panel);
  type(input, "back");
  const section = panel.getByRole("region", { name: "1 of 2 jobs that need attention" });
  expect(section.querySelectorAll("strong[data-job-id]")).toHaveLength(1);
  expect(tab(panel, "Active").textContent).toBe("Active2");
  expect(names()).toEqual(["Customer feedback digest", "Backup check"]);
  type(input, "c");
  expect(panel.getByRole("region", { name: "2 jobs need attention" })).toBeTruthy();
  type(input, "backup");
  expect(panel.queryByRole("region", { name: /attention/ })).toBeNull();
  expect(names()).toEqual(["Backup check"]);
});

it("clears the search with Escape or the x button, and keeps Escape for the panel on an empty input", async () => {
  stubJobs(() => [on("a", "Bank sync")]);
  const panel = mount();
  const input = await searchBox(panel);
  expect(input.placeholder).toBe("Search 1 job");
  expect(panel.queryByRole("button", { name: "Clear search" })).toBeNull();
  type(input, "x");
  // `fireEvent` returns false when the event is handled, so the panel does not close.
  expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
  expect(input.value).toBe("");
  expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(true);
  type(input, "bank");
  fireEvent.click(panel.getByRole("button", { name: "Clear search" }));
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
});

it("clears the search for a new agent and after a new job, and hides the input without a job", async () => {
  const lists: Record<string, object[]> = { ledger: [off("a", "Bank sync")], clerk: [on("b", "Daily brief")], empty: [] };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      const created = on("new", "Sample brief");
      lists.clerk!.push(created);
      return Response.json(created, { status: 201 });
    }
    return Response.json(lists[url.split("agent=")[1]!] ?? []);
  }));
  const [agent, setAgent] = createSignal("ledger");
  const panel = mount(() => local, agent);
  type(await searchBox(panel), "bank");
  setAgent("clerk");
  await panel.findByText("Daily brief");
  const input = await searchBox(panel);
  expect(input.value).toBe("");
  type(input, "zzz");
  fireEvent.click(panel.getByRole("button", { name: "New job" }));
  fireEvent.input(panel.getByLabelText("Name"), { target: { value: "Sample brief" } });
  fireEvent.input(panel.getByLabelText("Prompt"), { target: { value: "Summarize updates" } });
  fireEvent.click(panel.getByRole("button", { name: "Create job" }));
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Sample brief"));
  expect((await searchBox(panel)).value).toBe("");
  setAgent("empty");
  await panel.findByRole("heading", { name: "No active jobs" });
  expect(panel.queryByRole("searchbox")).toBeNull();
});

it("does not find or count a private job that the viewer cannot see", async () => {
  stubJobs(() => [on("a", "Payroll notes", { ownerUserId: "bob", credentialMode: "owner" }), on("b", "Team notes")]);
  const panel = mount(() => ({ ...local, multiUser: true, isStaff: true, isSuperadmin: true, user: { id: "alice", role: "superadmin" } }));
  const input = await searchBox(panel);
  expect(input.placeholder).toBe("Search 1 job");
  type(input, "notes");
  expect(names()).toEqual(["Team notes"]);
  expect(tab(panel, "Active").textContent).toBe("Active1");
});

it("keeps the search on a list refresh, and drops the notice when the search changes", async () => {
  let label = "Bank sync";
  stubJobs(() => [on("a", label), on("b", "Daily brief")]);
  const fetchFixture = vi.mocked(fetch);
  const read = fetchFixture.getMockImplementation()!;
  let off = false;
  fetchFixture.mockImplementation(async (input, init) => {
    if (init?.method !== "PATCH") return off ? Response.json([on("a", label), { ...on("b", "Daily brief"), enabled: false }]) : read(input, init);
    off = true;
    return Response.json({});
  });
  const panel = mount();
  const input = await searchBox(panel);
  fireEvent.click(await panel.findByRole("switch", { name: "Run Daily brief on schedule" }));
  await panel.findByText("Daily brief moved to Disabled.");
  type(input, "bank");
  expect(panel.queryByText("Daily brief moved to Disabled.")).toBeNull();
  label = "Bank export";
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(names()).toEqual(["Bank export"]));
  expect((await searchBox(panel)).value).toBe("bank");
});

/** A gateway with one job. It keeps the delivery list that the panel saves. */
async function alertGateway(over: object = {}, saved: object[] = [{ target: "slack", channel: "C0123" }]) {
  let deliver = saved;
  const patches: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/me/durable-mode") return Response.json({ enabled: true });
    if (init?.method === "PATCH") {
      const patch = JSON.parse(String(init.body));
      patches.push(patch);
      deliver = patch.deliver;
      return Response.json({ ...job, ...over, deliver });
    }
    if (path.includes("/api/schedules?agent=ledger")) return Response.json([{ ...job, ...over, deliver }]);
    return Response.json([], { status: 404 });
  }));
  // Natural conversations is on. The setting is cached for the whole page.
  await saveDurableMode(true);
  patches.length = 0;
  return patches;
}
const alerts = (panel: ReturnType<typeof within>) => panel.queryByRole("menuitemcheckbox", { name: "Alerts in my Open loops" });
async function openMore(panel: ReturnType<typeof within>) {
  fireEvent.click(await panel.findByRole("button", { name: "More for Bank sync" }));
}

it("turns the alerts of a job in my Open loops on and off, and keeps the other targets", async () => {
  const patches = await alertGateway();
  const panel = mount();
  await openMore(panel);
  await waitFor(() => expect(alerts(panel)?.getAttribute("aria-checked")).toBe("false"));
  fireEvent.click(alerts(panel)!);
  await waitFor(() => expect(patches).toEqual([{ deliver: [{ target: "slack", channel: "C0123" }, { target: "openLoops", user: "local" }] }]));
  await waitFor(async () => {
    if (!alerts(panel)) await openMore(panel);
    expect(alerts(panel)?.getAttribute("aria-checked")).toBe("true");
  });
  fireEvent.click(alerts(panel)!);
  await waitFor(() => expect(patches[1]).toEqual({ deliver: [{ target: "slack", channel: "C0123" }] }));
});

it("does not offer the alerts of another person's private job, or on a linked gateway", async () => {
  const me: Requester = { ...local, multiUser: true, user: { id: "u1", email: "ada@example.test" } };
  const patches = await alertGateway({ credentialMode: "owner", ownerUserId: "u2", ownerDisplayName: "Bo" });
  const [requester, setRequester] = createSignal(me);
  const panel = mount(requester);
  await openMore(panel);
  await waitFor(() => expect(alerts(panel)).toBeTruthy());
  expect(alerts(panel)!.getAttribute("aria-disabled")).toBe("true");
  expect(alerts(panel)!.getAttribute("aria-description")).toBe("Only the owner can change this job");
  fireEvent.click(alerts(panel)!);
  expect(patches).toEqual([]);
  setRequester({ ...me, gateway: "Studio" });
  await openMore(panel);
  await panel.findByRole("menuitem", { name: "Delete" });
  expect(alerts(panel)).toBeNull();
});

it("does not count a channel entry as my alert", async () => {
  await alertGateway({}, [{ target: "openLoops", channel: "beds" }]);
  const panel = mount();
  await openMore(panel);
  await waitFor(() => expect(alerts(panel)?.getAttribute("aria-checked")).toBe("false"));
});
