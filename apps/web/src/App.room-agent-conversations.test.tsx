// @vitest-environment jsdom
import { toArrangement } from "./test-arrangement";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

let root: HTMLElement;
let dispose: (() => void) | undefined;
// Noon: the count of today's runs must not change when the test runs just after midnight.
const now = new Date(2026, 11, 18, 12).getTime();
const startedBy = { id: "local", name: "Thinh Dinh" };
const agents = [{ id: "pom", name: "Pom" }, { id: "lode", name: "Lode" }, { id: "jony", name: "Jony" }];
const room = { id: "launch", name: "Launch review", role: "owner", ownerUserId: "local",
  owner: { id: "local", name: "Thinh Dinh" }, people: [], shares: [], agents };
const ask = { id: "r_1", role: "user", sender: "Thinh Dinh", senderId: "local", timestamp: now - 340_000,
  text: "@pom is the fix ready?", mentions: [{ agentId: "pom", state: "replied", replyId: "r_2", live: { status: "waiting", startedBy } }] };
const pomAsks = { id: "r_2", role: "assistant", agentId: "pom", sender: "Pom", timestamp: now - 300_000, toolCallCount: 0,
  text: "Lode merged it, see `@lode`. @jony can you check the picker?",
  mentions: [{ agentId: "jony", state: "working", agentRunId: "ar_jony", live: { status: "working", startedBy } }] };
const origin = { kind: "room", agentId: "pom", roomId: "launch", room: "Launch review", request: "@pom is the fix ready?", user: { name: "Thinh Dinh" } };
const agentRun = { handedOff: true, parentRunId: null, conversationId: "c_1", callerAgentId: "pom", callerName: "Pom", toolCallId: "", origin, waits: [], hop: 1 };
const jonyRun = { ...agentRun, id: "ar_jony", agentId: "jony", name: "Jony", task: "Check the picker.", status: "working", startedAt: now - 300_000 };
const lodeRun = { ...agentRun, id: "ar_lode", agentId: "lode", name: "Lode", task: "Confirm you’re on ALG-898.", status: "done", startedAt: now - 1_000_000, endedAt: now - 950_000,
  origin: { ...origin, threadId: "th_1", thread: "Picker colors" } };
const detail = (run: typeof jonyRun) => ({ ...run, canStop: true, hopLimit: 3, user: { name: "Thinh Dinh" },
  path: [{ agentId: "pom", name: "Pom" }, { agentId: run.agentId, name: run.name }],
  task: "Lode merged it. Jony can you check the picker?", origin: { ...run.origin, mentionAt: 16 }, steps: { items: [], live: null }, children: [] });

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 0;
  onopen?: () => void;
  constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
  send() {}
  close() { this.readyState = 3; }
}

let runs: object[];
let posts: string[];
function routes(handler?: (url: string, init?: RequestInit) => Response | undefined) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const custom = handler?.(url, init);
    if (init?.method === "POST") posts.push(url);
    if (custom) return custom;
    if (url === "/api/capabilities") return Response.json({ multiUser: false, extensions: { agentConversations: true }, agents: [], version: 2 });
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true });
    if (url === "/api/me/sidebar-arrangement") return Response.json(toArrangement({ agentIds: [] }));
    if (url === "/api/me/agent-activity") return Response.json({ agents: {} });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (url === "/api/rooms") return Response.json({ items: [{ ...room, pinned: false, unread: false, working: false }] });
    if (url === "/api/rooms/launch") return Response.json(room);
    if (url === "/api/rooms/launch/threads") return Response.json({ items: [] });
    if (url.startsWith("/api/rooms/launch/feed?")) return Response.json({ items: [ask, pomAsks], hasBefore: false, hasAfter: false, live: null, roomRuns: [], roomQueued: [] });
    if (url === "/api/rooms/launch/agent-runs") return Response.json({ items: runs });
    if (url === "/api/rooms/launch/agent-runs/ar_jony") return Response.json(detail(jonyRun));
    return Response.json([]);
  }));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now });
  localStorage.clear();
  sessionStorage.clear();
  runs = [jonyRun, lodeRun];
  posts = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  history.replaceState({}, "", "/rooms/launch");
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  dispose?.();
  root.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the mention of an agent as a pill, and leaves the one in code as text", async () => {
  routes();
  dispose = render(() => <App />, root);
  const page = within(root);
  const pill = await page.findByRole("button", { name: "@Jony, Working" });
  expect(pill.textContent).toBe("@Jony");
  expect(page.getByText("@lode").tagName).toBe("CODE");
  expect(page.queryByRole("button", { name: /@Lode/ })).toBeNull();
});

it("says in the tool row who an agent replies to", async () => {
  routes();
  dispose = render(() => <App />, root);
  const page = within(root);
  const hint = await page.findByText("Agents reply when you or another agent @mentions them.");
  expect(hint.parentElement!.contains(page.getByRole("button", { name: "Send" }))).toBe(true);
  expect(page.queryByText(/Agents only reply when you @mention them/)).toBeNull();
});

const barButton = (page: ReturnType<typeof within>) => page.findByRole("button", { name: "Agent Conversations" });

it("lists the runs that agents started in the room, and opens one with Back and Escape", async () => {
  routes();
  dispose = render(() => <App />, root);
  const page = within(root);
  const button = await barButton(page);
  expect(button.previousElementSibling?.getAttribute("aria-label")).toBe("Instructions and notes");
  fireEvent.click(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  const panel = within(await page.findByRole("region", { name: "Agent Conversations" }));
  expect(await panel.findByText("1 working")).toBeTruthy();
  expect(panel.getByRole("heading", { name: /^Started in this room/ }).textContent).toBe("Started in this room2 today");
  const rows = panel.getAllByRole("listitem");
  expect(rows[0].textContent).toContain("Jony asked by PomCheck the picker.");
  expect(rows[1].textContent).toContain("Lode asked by Pom · Picker colors");

  fireEvent.click(within(rows[0]).getByRole("button"));
  const run = within(await page.findByRole("region", { name: "Jony’s run" }));
  expect((await run.findByRole("list", { name: "Path" })).textContent).toBe("TDThinhPomJony");
  expect(run.getByText("Everyone in this room can see this run.")).toBeTruthy();
  expect(document.querySelector(".agent-run-request .room-mention-tag")?.textContent).toBe("@Jony");
  fireEvent.click(run.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(posts).toContain("/api/rooms/launch/agent-runs/ar_jony/stop"));

  fireEvent.keyDown(run.getByRole("button", { name: "Back to Agent Conversations" }), { key: "Escape" });
  await waitFor(() => expect(document.activeElement?.getAttribute("data-run-id")).toBe("ar_jony"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("false"));
  expect(document.activeElement).toBe(button);
});

it("opens the agent run from its pill, with the list behind Back", async () => {
  routes();
  dispose = render(() => <App />, root);
  const page = within(root);
  const pill = await page.findByRole("button", { name: "@Jony, Working" });
  fireEvent.click(pill);
  fireEvent.click(await page.findByRole("button", { name: "Open run" }));
  const run = within(await page.findByRole("region", { name: "Jony’s run" }));
  expect((await barButton(page)).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(run.getByRole("button", { name: "Back to Agent Conversations" }));
  expect(await page.findByRole("region", { name: "Agent Conversations" })).toBeTruthy();
});

it("says that no agent asked another one this week", async () => {
  runs = [];
  routes();
  dispose = render(() => <App />, root);
  const page = within(root);
  fireEvent.click(await barButton(page));
  expect(await page.findByText("No agent conversations in this room this week. When an agent mentions another agent, you see the run here.")).toBeTruthy();
});

it("says why the steps of a run on an offline computer are missing", async () => {
  routes((url) => url === "/api/rooms/launch/agent-runs/ar_jony"
    ? Response.json({ ...detail(jonyRun), agentId: "jony@Mac-Studio", offlineSince: now, canStop: false }) : undefined);
  dispose = render(() => <App />, root);
  const page = within(root);
  fireEvent.click(await barButton(page));
  fireEvent.click(await page.findByRole("button", { name: /^Jony/ }));
  expect(await page.findByText("The steps aren’t available while Mac-Studio is offline.")).toBeTruthy();
  expect(page.queryByRole("button", { name: "Stop" })).toBeNull();
});

it("shows that the run of a member’s request waits, and lets the member stop it", async () => {
  const waiting = { ...ask, mentions: [{ agentId: "pom", state: "replied", replyId: "r_2",
    live: { status: "waiting", runId: "t_pom", waitingFor: [{ agentId: "jony", name: "Jony" }], startedBy } }] };
  routes((url) => {
    if (url.startsWith("/api/rooms/launch/feed?")) return Response.json({ items: [waiting, pomAsks], hasBefore: false, hasAfter: false, live: null, roomRuns: [], roomQueued: [] });
    if (url === "/api/rooms/launch/feed/messages/r_1") return Response.json(waiting);
    if (url === "/api/rooms/launch/feed/messages/r_2") return Response.json({ ...pomAsks, reasoning: [], toolCalls: [] });
  });
  dispose = render(() => <App />, root);
  const page = within(root);
  fireEvent.click(await page.findByRole("button", { name: "@pom, Waiting" }));
  fireEvent.click(await page.findByRole("button", { name: "Open run" }));
  const panel = within(await page.findByRole("complementary", { name: "Run" }));
  expect(await panel.findByText("Waiting for Jony", { selector: "[role=status]" })).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(posts).toContain("/api/rooms/launch/agents/pom/stop"));
});

it("shows the runs and pills of a room on a linked gateway through the relay", async () => {
  const relay = "/api/relay/gateways/Studio";
  const q = (id: string) => id + "@Studio";
  const remote = (run: typeof jonyRun) => ({ ...run, agentId: q(run.agentId), callerAgentId: q(run.callerAgentId),
    origin: { ...run.origin, agentId: q(run.origin.agentId), roomId: q("launch") } });
  const reply = { ...pomAsks, agentId: q("pom"), mentions: [{ ...pomAsks.mentions[0], agentId: q("jony") }] };
  routes((url) => {
    if (url === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Studio" }] });
    if (url === relay + "/api/capabilities") return Response.json({ version: 2, multiUser: true, extensions: { agentConversations: true } });
    if (url === relay + "/api/rooms/launch") return Response.json({ ...room, id: q("launch"), agents: agents.map((a) => ({ ...a, id: q(a.id) })) });
    if (url === relay + "/api/rooms/launch/threads") return Response.json({ items: [] });
    if (url.startsWith(relay + "/api/rooms/launch/feed?")) return Response.json({ items: [reply], hasBefore: false, hasAfter: false, live: null, roomRuns: [], roomQueued: [] });
    if (url === relay + "/api/rooms/launch/agent-runs") return Response.json({ items: [remote(jonyRun)] });
    if (url === relay + "/api/rooms/launch/agent-runs/ar_jony") return Response.json({ ...remote(jonyRun), canStop: true, hopLimit: 3,
      path: [{ agentId: q("pom"), name: "Pom" }, { agentId: q("jony"), name: "Jony" }], steps: { items: [], live: null }, children: [] });
  });
  history.replaceState({}, "", "/rooms/Studio/launch");
  dispose = render(() => <App />, root);
  const page = within(root);
  expect(await page.findByRole("button", { name: "@Jony, Working" })).toBeTruthy();
  fireEvent.click(await barButton(page));
  fireEvent.click(await page.findByRole("button", { name: /^Jony asked by Pom/ }));
  const run = within(await page.findByRole("region", { name: "Jony’s run" }));
  fireEvent.click(await run.findByRole("button", { name: "Stop" }));
  await waitFor(() => expect(posts).toEqual([relay + "/api/rooms/launch/agent-runs/ar_jony/stop"]));
});

it("shows the runs that the agent of a room run asked for, although no tool call started them", async () => {
  const nested = { ...lodeRun, id: "ar_nested", parentRunId: "ar_jony", callerAgentId: "jony", callerName: "Jony", task: "Name the colors." };
  routes((url) => url === "/api/rooms/launch/agent-runs/ar_jony" ? Response.json({ ...detail(jonyRun), children: [nested] })
    : url === "/api/rooms/launch/agent-runs/ar_nested" ? Response.json({ ...detail(jonyRun), ...nested, children: [] }) : undefined);
  dispose = render(() => <App />, root);
  const page = within(root);
  fireEvent.click(await barButton(page));
  fireEvent.click(await page.findByRole("button", { name: /^Jony/ }));
  const run = within(await page.findByRole("region", { name: "Jony’s run" }));
  expect(await run.findByText("Asking Lode")).toBeTruthy();
  fireEvent.click(run.getByRole("button", { name: /Name the colors\./ }));
  expect(await page.findByRole("region", { name: "Lode’s run" })).toBeTruthy();
});

it("shows no pill in a request whose mention was at its start, although the text names the agent", async () => {
  const task = "Check what Jony wrote yesterday.";
  routes((url) => url === "/api/rooms/launch/agent-runs/ar_jony" ? Response.json({ ...detail(jonyRun), task }) : undefined);
  dispose = render(() => <App />, root);
  const page = within(root);
  fireEvent.click(await barButton(page));
  const panel = within(await page.findByRole("region", { name: "Agent Conversations" }));
  fireEvent.click(within((await panel.findAllByRole("listitem"))[0]).getByRole("button"));
  const run = within(await page.findByRole("region", { name: "Jony’s run" }));
  expect(await run.findByText(task)).toBeTruthy();
  expect(document.querySelector(".agent-run-request .room-mention-tag")).toBeNull();
});

it("shows each asked run at the turn that asked it, before the later steps, and the reply once", async () => {
  const turn = (id: string, parts: object[]) => ({ id, role: "assistant", sender: "Jony", timestamp: now, text: "", toolCallCount: 0,
    reasoning: [], toolCalls: [], parts });
  const nested = { ...lodeRun, id: "ar_nested", parentRunId: "ar_jony", callerAgentId: "jony", callerName: "Jony",
    task: "Name the colors.", turnId: "r_3" };
  routes((url) => url === "/api/rooms/launch/agent-runs/ar_jony" ? Response.json({ ...detail(jonyRun), status: "done", endedAt: now,
    reply: "Lode, name the colors.", children: [nested], steps: { live: null, items: [
      turn("r_3", [{ type: "text", text: "Lode, name the colors." }]),
      turn("quiet", [{ type: "tool", call: { id: "t1", name: "read", arguments: { path: "palette.md" }, status: "done", isError: false } }]),
    ] } }) : undefined);
  dispose = render(() => <App />, root);
  const page = within(root);
  fireEvent.click(await barButton(page));
  fireEvent.click(await page.findByRole("button", { name: /^Jony/ }));
  const run = await page.findByRole("region", { name: "Jony’s run" });
  await within(run).findByRole("heading", { name: "Reply" });
  for (const fold of within(run).queryAllByRole("button", { expanded: false })) fireEvent.click(fold);
  await waitFor(() => expect(run.textContent).toContain("palette.md"));
  expect(run.textContent!.indexOf("Asking Lode")).toBeGreaterThan(-1);
  expect(run.textContent!.indexOf("Asking Lode")).toBeLessThan(run.textContent!.indexOf("palette.md"));
  expect(run.textContent!.split("Lode, name the colors.")).toHaveLength(2);
});

it("shows no asking step for a run whose steps are missing because its computer is offline", async () => {
  const nested = { ...lodeRun, id: "ar_nested", parentRunId: "ar_jony", callerAgentId: "jony", callerName: "Jony", task: "Name the colors." };
  routes((url) => url === "/api/rooms/launch/agent-runs/ar_jony"
    ? Response.json({ ...detail(jonyRun), agentId: "jony@Mac-Studio", offlineSince: now, canStop: false, children: [nested] }) : undefined);
  dispose = render(() => <App />, root);
  const page = within(root);
  fireEvent.click(await barButton(page));
  fireEvent.click(await page.findByRole("button", { name: /^Jony/ }));
  expect(await page.findByText("The steps aren’t available while Mac-Studio is offline.")).toBeTruthy();
  expect(page.queryByText("Asking Lode")).toBeNull();
});

// Seam of the Testing Decisions of ALG-1166 (spec approved by Pom on the issue).
const capabilities = (extensions: Record<string, boolean>) => Response.json({ multiUser: false, extensions, agents: [], version: 2 });

it("keeps the panel button while a run works with the feature off, and takes it away after that", async () => {
  routes((url) => url === "/api/capabilities" ? capabilities({}) : undefined);
  dispose = render(() => <App />, root);
  const page = within(root);
  const button = await barButton(page);
  runs = [lodeRun];
  await vi.advanceTimersByTimeAsync(5_000);
  await waitFor(() => expect(button.isConnected).toBe(false));
  // People still mention agents: the pills stay.
  expect(page.getByRole("button", { name: /^@Jony/ })).toBeTruthy();
});

it.each([
  ["off, although this computer is on", {}, false],
  ["on, although this computer is off", { agentConversations: true }, true],
])("follows the switch of a linked room that is %s", async (_name, linked, shown) => {
  const relay = "/api/relay/gateways/Studio";
  runs = [lodeRun];
  let answered = false;
  routes((url) => {
    if (url === "/api/capabilities") return capabilities(shown ? {} : { agentConversations: true });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Studio" }] });
    if (url === relay + "/api/capabilities") {
      answered = true;
      return Response.json({ version: 2, multiUser: true, extensions: linked });
    }
    if (url === relay + "/api/rooms/launch") return Response.json({ ...room, id: "launch@Studio" });
    if (url === relay + "/api/rooms/launch/threads") return Response.json({ items: [] });
    if (url.startsWith(relay + "/api/rooms/launch/feed?")) return Response.json({ items: [], hasBefore: false, hasAfter: false, live: null, roomRuns: [], roomQueued: [] });
    if (url === relay + "/api/rooms/launch/agent-runs") return Response.json({ items: runs });
  });
  history.replaceState({}, "", "/rooms/Studio/launch");
  dispose = render(() => <App />, root);
  const page = within(root);
  await waitFor(() => expect(answered).toBe(true));
  await page.findByRole("button", { name: "Instructions and notes" });
  await vi.advanceTimersByTimeAsync(100);
  expect(!!page.queryByRole("button", { name: "Agent Conversations" })).toBe(shown);
});

it("keeps the panel button of a linked room while the gateway has not answered, and after it fails", async () => {
  const relay = "/api/relay/gateways/Studio";
  runs = [lodeRun];
  let fail: ((response: Response) => void) | undefined;
  const pending = new Promise<Response>((resolve) => { fail = resolve; });
  let asked = false;
  routes((url) => {
    if (url === "/api/capabilities") return capabilities({});
    if (url === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Studio" }] });
    if (url === relay + "/api/capabilities") {
      asked = true;
      // The stub is async, so it waits for this promise.
      return pending as unknown as Response;
    }
    if (url === relay + "/api/rooms/launch") return Response.json({ ...room, id: "launch@Studio" });
    if (url === relay + "/api/rooms/launch/threads") return Response.json({ items: [] });
    if (url.startsWith(relay + "/api/rooms/launch/feed?")) return Response.json({ items: [], hasBefore: false, hasAfter: false, live: null, roomRuns: [], roomQueued: [] });
    if (url === relay + "/api/rooms/launch/agent-runs") return Response.json({ items: runs });
  });
  history.replaceState({}, "", "/rooms/Studio/launch");
  dispose = render(() => <App />, root);
  const page = within(root);
  await waitFor(() => expect(asked).toBe(true));
  expect(await barButton(page)).toBeTruthy();
  fail!(Response.json({}, { status: 502 }));
  await vi.advanceTimersByTimeAsync(100);
  expect(page.queryByRole("button", { name: "Agent Conversations" })).toBeTruthy();
});
