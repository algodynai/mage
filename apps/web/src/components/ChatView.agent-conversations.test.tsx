// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getAllByRole, getByRole, getByText, queryByRole, queryAllByText, queryByText, waitFor, getAllByText, getByTitle, queryAllByRole } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import type { AgentRun, AgentRunDetail } from "@mage/shared/types";
import { ChatView } from "./ChatView";
import { ToolbarOnlyShell } from "./ChatView.test-shell";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { saveDurableMode } from "../api/durable-mode";
import { setDetailLevel } from "../lib/detail-level";
import { PageNavigationContext } from "../api/core";

const signedIn = vi.hoisted(() => ({ role: undefined as string | undefined }));
vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: signedIn.role ? { user: { id: "conversations", role: signedIn.role } } : null }) }));

const run = (patch: Partial<AgentRun>): AgentRun => ({
  id: "n2", conversationId: "c1", parentRunId: null, agentId: "pom", name: "Pom", callerAgentId: "iris", callerName: "Iris",
  toolCallId: "ask-pom", origin: { kind: "chat", agentId: "iris", conversation: "main", request: "Roadmap check\nmore" },
  task: "Check the roadmap", status: "done", waits: [], startedAt: Date.now() - 300_000, endedAt: Date.now() - 30_000,
  hop: 1, ...patch,
});
const lode = (patch: Partial<AgentRun> = {}) => run({ id: "n3", parentRunId: "n2", agentId: "lode", name: "Lode",
  callerAgentId: "pom", callerName: "Pom", toolCallId: "ask-lode", task: "Read the changelog", hop: 2, ...patch });

let runs: AgentRun[];
/** What the linked gateway of the chat answers about its capabilities: its extensions, or a failed status. */
let linkedCapabilities: Record<string, boolean> | number;
let chatAgent: string;
let askableStatus: number;
let askableLimit: number | undefined;
let details: Record<string, AgentRunDetail | number>;
let listStatus: number;
let summaries: unknown[];
let stopped: string[];
let stopStatus: number;
let feed: unknown[];
let container: HTMLDivElement;
let dispose: (() => void) | undefined;

function installFetch() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = decodeURIComponent(String(input).split("?")[0]!);
    const chat = `/api/agents/${chatAgent}`;
    if (/^\/api\/relay\/gateways\/[^/]+\/api\/capabilities$/.test(path)) return typeof linkedCapabilities === "number"
      ? Response.json({}, { status: linkedCapabilities })
      : Response.json({ version: 2, multiUser: true, extensions: linkedCapabilities, user: { id: "operator", role: "superadmin" } });
    if (path === chat) return Response.json({ id: chatAgent, name: "Pom", gateway: chatAgent.split("@")[1], durable: true, model: { provider: "openai", model: "gpt" } });
    if (path === `${chat}/agent-runs`) return listStatus === 200 ? Response.json({ items: runs, conversations: summaries }) : Response.json({}, { status: listStatus });
    if (path === `${chat}/askable-agents`) return askableStatus !== 200 ? Response.json({}, { status: askableStatus }) : Response.json({ agents: [{ id: "gordon", name: "Gordon", gateway: "Mac-Studio" }], instructions: "You can ask Gordon.", ...(askableLimit && { hopLimit: askableLimit }) });
    const linked = path!.match(/^\/api\/agent-conversations\/c1\/runs\/([^/]+)(\/stop)?$/);
    if (linked) {
      if (linked[2]) return Response.json({ status: "stopped" });
      const found = details[linked[1]!] ?? 404;
      return typeof found === "number" ? Response.json({}, { status: found }) : Response.json(found);
    }
    const stop = path!.match(/agent-runs\/([^/]+)\/stop$/);
    if (stop && init?.method === "POST") { stopped.push(stop[1]!); return Response.json({ status: "stopped" }, { status: stopStatus }); }
    const detail = path!.match(/^\/api\/agents\/([^/]+)\/agent-runs\/([^/]+)$/);
    if (detail) {
      let found = details[detail[2]!] ?? 404;
      // A run on a linked gateway has its local copy under the caller.
      if (typeof found !== "number" && (found.gateway ? found.callerAgentId : found.agentId) !== detail[1]) found = 404;
      return typeof found === "number" ? Response.json({}, { status: found }) : Response.json(found);
    }
    if (path === "/api/me/durable-mode") return Response.json({ enabled: true });
    if (path!.endsWith("/feed")) return Response.json({ items: feed, hasBefore: false, hasAfter: false, live: null });
    if (path!.endsWith("/feed/messages/a1")) return Response.json({ id: "a1", timestamp: 1, text: "I asked Lode.", reasoning: [],
      toolCalls: [{ id: "ask-lode", name: "ask_agent", status: "done", isError: false, arguments: { action: "start", agent: "lode", message: "Read the changelog", mode: "async" } }] });
    if (path!.endsWith("/memory")) return Response.json({ topics: [], plan: { goals: [], nextSteps: [], updatedAt: null }, gauge: { inputTokens: 0, ceilingTokens: null } });
    if (path!.endsWith("/history")) return Response.json({ messages: [], isStreaming: false, activeTurn: null });
    if (path!.endsWith("/extensions")) return Response.json({ extensions: [] });
    if (path!.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path!.endsWith("/artifacts")) return Response.json({ items: [], total: 0, agentTotal: 0, nextCursor: null });
    if (/\/(threads|suggestions|dashboards|webhooks|schedules)$/.test(path!)) return Response.json([]);
    if (path === "/api/agents/sessions") return Response.json({ items: [] });
    return Response.json({});
  }));
}

function mount() {
  installFetch();
  history.replaceState({}, "", `/chat/${chatAgent}`);
  dispose = render(() => <PageNavigationContext.Provider value={() => false}>
    <Router><Route path="/chat/:agentId/:view?" component={() => <ToolbarOnlyShell><ChatView /></ToolbarOnlyShell>} /></Router>
  </PageNavigationContext.Provider>, container);
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal("WebSocket", class { static readonly OPEN = 1; readonly readyState = 0; close() {} });
  vi.stubGlobal("fetch", async () => Response.json({ enabled: true }));
  await saveDurableMode(true);
  setCapabilitiesForTests({ multiUser: true, user: { id: "conversations", role: "superadmin" }, extensions: { agentConversations: true } });
  linkedCapabilities = { agentConversations: true };
  setDetailLevel("full");
  runs = [];
  summaries = [];
  chatAgent = "pom";
  askableStatus = 200;
  askableLimit = 3;
  signedIn.role = undefined;
  details = {};
  listStatus = 200;
  stopped = [];
  stopStatus = 200;
  feed = [];
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  resetCapabilitiesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => getByRole(container, "button", { name });
const panel = () => getByRole(container, "region", { name: "Agent Conversations" });
async function openList() {
  await waitFor(() => button(/^Agent Conversations/));
  await waitFor(() => expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).includes("/agent-runs?"))).toBe(true));
  fireEvent.click(button(/^Agent Conversations/));
  await waitFor(() => panel());
}

describe("Agent Conversations list", () => {
  it("lists what the agent asked and was asked, live runs first, and whom it can ask", async () => {
    runs = [
      run({ id: "k2", agentId: "kit", name: "Kit", callerAgentId: "pom", callerName: "Pom", task: "Old done", startedAt: Date.now() - 60_000 }),
      run({ id: "g1", agentId: "gordon", name: "Gordon", callerAgentId: "pom", callerName: "Pom", task: "Still working", status: "working", startedAt: Date.now() - 120_000 }),
      run({ id: "old", callerAgentId: "pom", task: "Too old", startedAt: Date.now() - 9 * 86_400_000 }),
      run({ id: "n2", agentId: "pom", task: "Check the roadmap" }),
    ];
    mount();
    await openList();
    await waitFor(() => getByText(panel(), "Pom asked"));
    const rows = getAllByRole(panel(), "button").flatMap((row) => row.textContent!.match(/Still working|Old done|Check the roadmap/) ?? []);
    expect(rows).toEqual(["Still working", "Old done", "Check the roadmap"]);
    getByText(panel(), "1 working");
    getByText(panel(), "Asked of Pom");
    expect(panel().textContent).not.toContain("Too old");
    await waitFor(() => getByText(panel(), "Pom can ask"));
    getByText(panel(), "@Mac-Studio");
    getByText(panel(), "You can ask Gordon.");
  });

  it("says that there is nothing to show", async () => {
    mount();
    await openList();
    await waitFor(() => getByText(panel(), /No agent conversations this week/));
  });

  it("offers Retry after a failed first read and counts runs in the tooltip", async () => {
    listStatus = 500;
    mount();
    await openList();
    await waitFor(() => getByText(panel(), "Couldn’t load agent conversations."));
    runs = [run({ status: "working", endedAt: undefined, startedAt: Date.now() - 1000 })];
    listStatus = 200;
    fireEvent.click(getByRole(panel(), "button", { name: "Retry" }));
    await waitFor(() => getByText(panel(), "Asked of Pom"));
    getByRole(panel(), "img", { name: "Working" });
    const icon = button(/^Agent Conversations/);
    fireEvent.pointerOver(icon, { pointerType: "mouse" });
    await waitFor(() => getByText(document.body, "1 working · 1 today"));
  });

  it("has no panel when the run list is not there", async () => {
    listStatus = 404;
    mount();
    await waitFor(() => button("Memory"));
    await waitFor(() => expect(queryByRole(container, "button", { name: /^Agent Conversations/ })).toBeNull());
  });
});

const tool = (id: string, name: string, args: unknown) => ({ id, name, status: "done" as const, isError: false, arguments: args, result: { text: "ok" } });
const round = (...toolCalls: ReturnType<typeof tool>[]) => ({ role: "assistant" as const, id: "r1", text: "", timestamp: 1, toolCallCount: toolCalls.length, reasoning: [], toolCalls });
const askLode = tool("ask-lode", "ask_agent", { action: "start", agent: "lode", message: "Read the changelog", mode: "async" });
const detail = (base: AgentRun, patch: Partial<AgentRunDetail> = {}): AgentRunDetail => ({
  ...base, hopLimit: 3, user: { name: "Thinh" }, children: [],
  path: [{ agentId: "iris", name: "Iris" }, { agentId: base.agentId, name: base.name }],
  steps: { items: [round(tool("t1", "bash", { command: "ls" }))], live: null }, ...patch,
});
const row = (id: string) => container.querySelector<HTMLButtonElement>(`[data-run-id="${id}"]`)!;
async function openRow(id: string, name: string) {
  await waitFor(() => expect(row(id)).toBeTruthy());
  fireEvent.click(row(id));
  await waitFor(() => getByRole(container, "region", { name: `${name}’s run` }));
  return () => getByRole(container, "region", { name: `${name}’s run` });
}

describe("Agent Conversations run", () => {
  it("shows a waiting run, follows its step to the run below, and goes back with focus", async () => {
    const child = lode({ status: "working", endedAt: undefined, handedOff: true });
    const parent = run({ status: "waiting", endedAt: undefined, waitingFor: [{ runId: "n3", agentId: "lode", name: "Lode" }] });
    runs = [parent];
    details = {
      n2: detail(parent, { children: [child], steps: { items: [round(tool("t1", "bash", { command: "ls" }), askLode)], live: null } }),
      n3: detail(child),
    };
    mount();
    await openList();
    const pom = await openRow("n2", "Pom");
    expect(document.activeElement).toBe(getByRole(pom(), "button", { name: "Back to Agent Conversations" }));
    await waitFor(() => expect(pom().querySelector(".yp-activity__label")?.textContent).toBe("Waiting for Lode · 1 tool call · 1 agent asked"));
    getByText(pom(), "Asked by Iris", { exact: false });
    getByText(pom(), "Hop 1 of 3 with Iris");
    getByText(pom(), "Runs with Thinh’s access", { exact: false });
    await waitFor(() => expect(row("n3")).toBeTruthy());
    fireEvent.click(row("n3"));
    const below = await waitFor(() => getByRole(container, "region", { name: "Lode’s run" }));
    getByRole(below, "button", { name: "Back to Pom’s run" });
    fireEvent.keyDown(below, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(row("n3")));
    fireEvent.keyDown(pom(), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(row("n2")));
    fireEvent.keyDown(panel(), { key: "Escape" });
    await waitFor(() => expect(queryByRole(container, "region", { name: "Agent Conversations" })).toBeNull());
  });

  it.each([
    [{ status: "done" }, { reply: "All **merged**." }, "Done in 4:30", "Reply"],
    [{ status: "failed", error: "Login expired." }, {}, "Failed", "Login expired."],
    [{ status: "stopped", stoppedBy: "Thinh" }, {}, "Stopped", "Stopped by Thinh"],
    [{ status: "stopped" }, {}, "Stopped", "This run was stopped."],
  ] as const)("shows a finished run: %o", async (patch, extra, status, text) => {
    const found = run({ startedAt: Date.now() - 270_000, endedAt: Date.now(), ...patch });
    runs = [found];
    details = { n2: detail(found, extra) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByText(view(), text));
    getByText(view().querySelector("header")!, status);
    expect(queryByRole(view(), "button", { name: "Stop" })).toBeNull();
  });

  it("names the user by first name and initials, and times the work as the mockup does", async () => {
    const found = run({ startedAt: Date.now() - 500_000, endedAt: Date.now() });
    runs = [found];
    const timed = { ...tool("t1", "bash", { command: "ls" }), startedAt: found.startedAt, endedAt: found.startedAt + 500_000 };
    const short = { ...tool("t2", "bash", { command: "pwd" }), startedAt: found.startedAt, endedAt: found.startedAt + 4_000 };
    const instant = { ...tool("t3", "bash", { command: "id" }), startedAt: found.startedAt, endedAt: found.startedAt + 1_200 };
    details = { n2: detail(found, { user: { name: "Thinh Duong" }, reply: "Done.", steps: { items: [round(instant), round(short), round(timed)], live: null } }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => expect(view().querySelector(".yp-activity__label")?.textContent).toBe("Worked for 8:20 · 3 tool calls"));
    await waitFor(() => expect([...view().querySelectorAll(".yp-activity__history time")].map((time) => time.textContent)).toEqual(["1.2s", "4s", "8m 20s"]));
    expect(view().querySelector('[aria-label="Path"] li')?.textContent).toBe("TDThinh");
    getByText(view(), "Runs with Thinh’s access", { exact: false });
  });

  it.each(["simple", "full"] as const)("shows a tool result as the Conversation detail setting says: %s", async (mode) => {
    setDetailLevel(mode);
    const found = run({});
    runs = [found];
    const listing = { ...tool("t1", "bash", { command: "ls" }), result: { text: "total 42" } };
    details = { n2: detail(found, { reply: "Done.", steps: { items: [round(listing)], live: null } }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    const step = await waitFor(() => getByText(view(), /\bls\b/));
    fireEvent.click(step);
    if (mode === "full") await waitFor(() => expect(queryAllByText(view(), /total 42/).length).toBeGreaterThan(0));
    else expect(queryByText(view(), /total 42/)).toBeNull();
  });

  it("offers Retry when a run does not load, and says when it used no tool", async () => {
    const found = run({});
    runs = [found];
    details = { n2: 500 };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByText(view(), "Couldn’t load this run."));
    details = { n2: detail(found, { reply: "Nothing to do.", steps: { items: [], live: null } }) };
    getByRole(view(), "button", { name: "Retry" }).focus();
    fireEvent.click(getByRole(view(), "button", { name: "Retry" }));
    await waitFor(() => getByText(view(), "Replied without using a tool."));
    getByText(view(), "Nothing to do.");
    expect(document.activeElement).toBe(getByRole(view(), "button", { name: "Back to Agent Conversations" }));
  });

  it("says when a run is not available", async () => {
    runs = [run({})];
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByText(view(), "This run isn’t available."));
    getByRole(view(), "button", { name: "Close panel" });
  });

  it.each([403, 404])("removes the last detail of a run that answers %i", async (code) => {
    const found = run({ status: "working", endedAt: undefined });
    runs = [found];
    details = { n2: detail(found) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByRole(view(), "button", { name: "Stop" }));
    details = { n2: code };
    await waitFor(() => getByText(view(), "This run isn’t available."), { timeout: 4500 });
    expect(queryByRole(view(), "button", { name: "Stop" })).toBeNull();
    expect(queryByText(view(), "Working")).toBeNull();
    expect(queryByText(view(), "Runs with", { exact: false })).toBeNull();
    expect(queryByText(view(), "Check the roadmap")).toBeNull();
  }, 10_000);

  it("keeps the last detail when a later read fails", async () => {
    const found = run({ status: "working", endedAt: undefined });
    runs = [found];
    details = { n2: detail(found) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByRole(view(), "button", { name: "Stop" }));
    details = { n2: 500 };
    const reads = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).endsWith("/agent-runs/n2")).length;
    const before = reads();
    await waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 4500 });
    getByText(view(), "Check the roadmap");
    getByRole(view(), "button", { name: "Stop" });
  }, 10_000);

  it("reads an open run again at once when it changes, also when the chat agent has no part in it", async () => {
    const sockets: { onopen?: () => void; onmessage?: (event: { data: string }) => void; readyState: number }[] = [];
    vi.stubGlobal("WebSocket", class {
      static readonly OPEN = 1;
      readyState = 0;
      onopen?: () => void;
      onmessage?: (event: { data: string }) => void;
      constructor() { sockets.push(this); queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
      send() {}
      close() {}
    });
    const found = run({});
    const child = lode();
    runs = [found];
    details = { n2: detail(found, { children: [child], steps: { items: [round(askLode)], live: null } }), n3: detail(child) };
    mount();
    await openList();
    await openRow("n2", "Pom");
    await waitFor(() => expect(row("n3")).toBeTruthy());
    fireEvent.click(row("n3"));
    const below = await waitFor(() => getByRole(container, "region", { name: "Lode’s run" }));
    await waitFor(() => getByText(below, "Read the changelog"));
    details.n3 = detail(child, { task: "Read the changelog again" });
    for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ type: "agent_run_changed", agentId: "lode", runId: "n3", status: "done" }) });
    await waitFor(() => getByText(below, "Read the changelog again"));
  });

  it("stops a live run and says when that fails", async () => {
    const found = run({ status: "working", endedAt: undefined });
    runs = [found];
    details = { n2: detail(found) };
    stopStatus = 500;
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    fireEvent.click(await waitFor(() => getByRole(view(), "button", { name: "Stop" })));
    await waitFor(() => getByText(view(), "Couldn’t stop this run. Try again."));
    stopStatus = 200;
    details = { n2: detail(run({ status: "stopped", stoppedBy: "Thinh" })) };
    const stopButton = getByRole(view(), "button", { name: "Stop" });
    stopButton.focus();
    fireEvent.click(stopButton);
    await waitFor(() => getByText(view(), "Stopped by Thinh"));
    expect(stopped).toEqual(["n2", "n2"]);
    // The Stop button is gone, so focus stays in the run and Escape still goes back.
    await waitFor(() => expect(document.activeElement).toBe(getByRole(view(), "button", { name: "Back to Agent Conversations" })));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(queryByRole(container, "region", { name: "Pom’s run" })).toBeNull());
  });

  it("keeps opened steps when a live run updates and after Back", async () => {
    const found = run({ status: "working", endedAt: undefined });
    const child = lode();
    runs = [found];
    details = { n2: detail(found, { children: [child], steps: { items: [round(tool("t1", "bash", { command: "ls -la" }), askLode)], live: null } }), n3: detail(child) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    const step = () => view().querySelector<HTMLDetailsElement>("details.yp-activity__tool")!;
    await waitFor(() => expect(step()).toBeTruthy());
    fireEvent.click(step().querySelector("summary")!);
    details.n2 = { ...(details.n2 as AgentRunDetail), task: "Check the roadmap again" };
    await waitFor(() => getByText(view(), "Check the roadmap again"), { timeout: 4500 });
    expect(step().open).toBe(true);
    fireEvent.click(row("n3"));
    fireEvent.click(await waitFor(() => getByRole(container, "button", { name: "Back to Pom’s run" })));
    await waitFor(() => expect(step()?.open).toBe(true));
  }, 10_000);
});

describe("Agent Conversations from the chat", () => {
  it("opens a run from its Asked row, marks the row, and closes on a second click", async () => {
    const child = lode({ callerAgentId: "pom", toolCallId: "ask-lode", handedOff: true });
    runs = [child];
    details = { n3: detail(child) };
    feed = [{ id: "a1", role: "assistant", text: "I asked Lode.", timestamp: 1, toolCallCount: 1, hasTrace: true }];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { queueMicrotask(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
      unobserve() {}
      disconnect() {}
    });
    mount();
    const asked = () => container.querySelector<HTMLButtonElement>(".feed-asked button")!;
    await waitFor(() => expect(asked()).toBeTruthy());
    fireEvent.click(asked());
    const view = await waitFor(() => getByRole(container, "region", { name: "Lode’s run" }));
    expect(asked().getAttribute("aria-current")).toBe("true");
    fireEvent.click(getByRole(view, "button", { name: "Back to Agent Conversations" }));
    // Back focuses the list row of the run, so that Escape closes the panel.
    await waitFor(() => expect(document.activeElement?.closest("[data-run-id='n3']")).toBeTruthy());
    expect(panel().contains(document.activeElement)).toBe(true);
    fireEvent.click(asked());
    await waitFor(() => getByRole(container, "region", { name: "Lode’s run" }));
    fireEvent.click(asked());
    await waitFor(() => expect(queryByRole(container, "region", { name: /run$|Agent Conversations/ })).toBeNull());
  });

  it("keeps focus in the panel after Back from a run that the list leaves out", async () => {
    const child = lode({ callerAgentId: "pom", toolCallId: "ask-lode", handedOff: true });
    runs = [{ ...child, status: "done", startedAt: Date.now() - 9 * 86_400_000 }];
    details = { n3: detail(child) };
    feed = [{ id: "a1", role: "assistant", text: "I asked Lode.", timestamp: 1, toolCallCount: 1, hasTrace: true }];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { queueMicrotask(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
      unobserve() {}
      disconnect() {}
    });
    mount();
    const asked = () => container.querySelector<HTMLButtonElement>(".feed-asked button")!;
    await waitFor(() => expect(asked()).toBeTruthy());
    fireEvent.click(asked());
    const view = await waitFor(() => getByRole(container, "region", { name: "Lode’s run" }));
    fireEvent.click(getByRole(view, "button", { name: "Back to Agent Conversations" }));
    await waitFor(() => expect(document.activeElement).toBe(getByRole(panel(), "button", { name: "Close panel" })));
  });
});

describe("Agent Conversations of a linked agent", () => {
  const pom = () => run({ agentId: "pom@Mac-Studio", callerAgentId: "iris@Mac-Studio" });
  const below = () => lode({ agentId: "lode@Mac-Studio", callerAgentId: "pom@Mac-Studio" });

  it("opens a run and the run below it under the suffixed agent IDs", async () => {
    chatAgent = "pom@Mac-Studio";
    runs = [pom()];
    details = {
      n2: detail(pom(), { children: [below()], steps: { items: [round(askLode)], live: null } }),
      n3: detail(below(), { reply: "Read it." }),
    };
    mount();
    await openList();
    await openRow("n2", "Pom");
    await waitFor(() => expect(row("n3")).toBeTruthy());
    fireEvent.click(row("n3"));
    const view = await waitFor(() => getByRole(container, "region", { name: "Lode’s run" }));
    await waitFor(() => getByText(view, "Read it."));
  });

  it("shows the list and a run of an older linked gateway without the new fields", async () => {
    chatAgent = "pom@Mac-Studio";
    askableStatus = 404;
    runs = [pom()];
    details = { n2: { ...pom(), reply: "Old reply.", steps: { items: [round(tool("t1", "bash", { command: "ls" }), askLode)], live: null } } };
    mount();
    await openList();
    await waitFor(() => getByText(panel(), "Asked of Pom"));
    expect(panel().textContent).not.toContain("can ask");
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByText(view(), "Old reply."));
    expect(view().querySelector("[aria-label='Path']")).toBeNull();
    expect(queryByText(view(), /^Hop /)).toBeNull();
    expect(row("n3")).toBeNull();
    getByText(view(), "Runs with your access", { exact: false });
  });
});

describe("Agent Conversations of a run on a linked gateway", () => {
  const remote = (patch: Partial<AgentRun> = {}) => run({ agentId: "iris@ridge", name: "Iris", gateway: "ridge",
    callerAgentId: "pom", callerName: "Pom", status: "working", endedAt: undefined, ...patch });
  const urls = () => vi.mocked(fetch).mock.calls.map(([input]) => decodeURIComponent(String(input)));

  it("reads and stops it through its conversation in the chat of a local agent", async () => {
    runs = [remote()];
    details = { n2: detail(runs[0]!, { stepsMissing: true, children: [lode()] }) };
    mount();
    await openList();
    const view = await openRow("n2", "Iris");
    await waitFor(() => getByText(view(), "The steps of Iris aren’t available here."));
    getByText(view(), "Asking Lode", { exact: false });
    expect(queryByText(view(), "Replied without using a tool.")).toBeNull();
    fireEvent.click(getByRole(view(), "button", { name: "Stop" }));
    await waitFor(() => expect(urls()).toContain("/api/agent-conversations/c1/runs/n2/stop"));
    expect(urls()).toContain("/api/agent-conversations/c1/runs/n2");
    expect(urls().filter((url) => url.includes("/agent-runs/n2"))).toEqual([]);
  });

  it("shows the additions of a run without steps oldest first, with their times, before the notice", async () => {
    runs = [remote()];
    const at = (minute: number) => new Date(2026, 0, 1, 10, minute).getTime();
    details = { n2: detail(runs[0]!, { stepsMissing: true, children: [lode()], additions: [
      { id: "a2", text: "Then the figs.", sentAt: at(41), readAt: at(42) },
      { id: "a1", text: "Also the crates.", sentAt: at(40) },
    ] }) };
    mount();
    await openList();
    const view = await openRow("n2", "Iris");
    await waitFor(() => getByText(view(), "The steps of Iris aren’t available here."));
    const all = view().textContent!;
    const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
    const positions = ["Asking Lode", clock.format(at(40)), "Also the crates.", clock.format(at(42)), "Then the figs.",
      "The steps of Iris aren’t available here."].map((text) => all.indexOf(text));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("adds new steps while the run is open, and opens the run below from its Asking box", async () => {
    runs = [remote()];
    const child = lode();
    const asks = round(tool("ask-lode", "ask_agent", { action: "start", agent: "lode", message: "Read the changelog", mode: "async" }));
    details = { n2: detail(runs[0]!, { children: [child] }), n3: detail(child, { reply: "Read it." }) };
    mount();
    await openList();
    const view = await openRow("n2", "Iris");
    await waitFor(() => expect(view().textContent).toContain("ls"));
    expect(view().textContent).not.toContain("Asking Lode");
    details.n2 = detail(runs[0]!, { children: [child], steps: { items: [round(tool("t1", "bash", { command: "ls" })), { ...asks, id: "r2" }], live: null } });
    await waitFor(() => expect(row("n3")).toBeTruthy(), { timeout: 5_000 });
    expect(view().textContent).toContain("Asking Lode");
    fireEvent.click(row("n3"));
    const below = await waitFor(() => getByRole(container, "region", { name: "Lode’s run" }));
    await waitFor(() => getByText(below, "Read it."));
  }, 10_000);

  it("shows the offline state in the panel row, and the note for an agent that an agent of the same gateway asked", async () => {
    const since = new Date().setHours(0, 1, 0, 0);
    runs = [remote({ offlineSince: since })];
    const child = remote({ id: "n3", parentRunId: "n2", agentId: "gordon@ridge", name: "Gordon", callerAgentId: "iris@ridge",
      callerName: "Iris", toolCallId: "ask-gordon", offlineSince: since });
    details = { n2: detail(runs[0]!, { stepsMissing: true, children: [child] }), n3: detail(child) };
    mount();
    await openList();
    await waitFor(() => expect(row("n2").textContent).toContain("ridge is offline"));
    getByRole(row("n2"), "img", { name: "Offline" });
    await openRow("n2", "Iris");
    await waitFor(() => expect(row("n3")).toBeTruthy());
    fireEvent.click(row("n3"));
    const view = await waitFor(() => getByRole(container, "region", { name: "Gordon’s run" }));
    await waitFor(() => expect(view.querySelector(".agent-run-offline")!.textContent)
      .toBe("ridge went offline at 12:01 AM. Gordon may still be working there. The rest shows when it’s back."));
  });

  it("names the date when the gateway went offline before yesterday", async () => {
    runs = [remote({ offlineSince: new Date(2020, 11, 24, 16, 40).getTime() })];
    details = { n2: detail(runs[0]!) };
    mount();
    await openList();
    const view = await openRow("n2", "Iris");
    await waitFor(() => expect(view().querySelector(".agent-run-offline")!.textContent).toContain("ridge went offline on Dec 24 at 4:40 PM."));
  });

  it("keeps the agent routes in the chat of a linked agent", async () => {
    chatAgent = "pom@ridge";
    runs = [remote({ agentId: "iris@ridge", callerAgentId: "pom@ridge", status: "done", endedAt: Date.now() })];
    details = { n2: detail({ ...runs[0]!, gateway: undefined }, { reply: "Weighed." }) };
    // The stub finds a run without a gateway under its asked agent.
    mount();
    await openList();
    const view = await openRow("n2", "Iris");
    await waitFor(() => getByText(view(), "Weighed."));
    expect(urls()).toContain("/api/agents/iris@ridge/agent-runs/n2");
    expect(urls().filter((url) => url.startsWith("/api/agent-conversations/"))).toEqual([]);
  });

  it.each([[{}, true], [{ fullView: false }, false]] as const)("shows the Full view only when the linked gateway allows it: %o", async (patch, full) => {
    runs = [remote({ status: "done", endedAt: Date.now() })];
    details = { n2: detail(runs[0]!, { reply: "Weighed.", ...patch }) };
    mount();
    await openList();
    const view = await openRow("n2", "Iris");
    await waitFor(() => getByText(view(), "Weighed."));
    fireEvent.click(view().querySelector(".yp-activity > summary")!);
    expect(!!view().querySelector(".yp-activity__tool")).toBe(full);
  });
});

describe("Agent Conversations of a run that needs the user's OK", () => {
  // A run above the one that asks can still work.
  const waiting = () => run({ status: "working", endedAt: undefined, needsOk: true });

  it("says so in the list and in the run header, with the hourglass", async () => {
    runs = [waiting()];
    details = { n2: detail(waiting()) };
    mount();
    await openList();
    await waitFor(() => getByText(row("n2"), "Needs your OK"));
    getByRole(row("n2"), "img", { name: "Waiting" });
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByText(view().querySelector("header")!, "Needs your OK"));
    getByRole(view().querySelector("header")!, "img", { name: "Waiting" });
  });

  it("names the wait in the activity line, and keeps the request without an answer out of the steps", async () => {
    const found = run({ status: "waiting", endedAt: undefined, needsOk: true });
    runs = [found];
    const pending = { id: "ask-lode", name: "ask_agent", status: "running" as const, isError: false, arguments: { action: "start", agent: "lode@Thinhs-MacBook", message: "Fix the bug" } };
    details = { n2: detail(found, { steps: { items: [round(tool("t1", "bash", { command: "ls" }))], live: { text: "", reasoning: [], toolCalls: [pending] } } }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => expect(view().querySelector(".yp-activity__label")?.textContent).toBe("Needs your OK · 1 tool call"));
    getByRole(view().querySelector(".yp-activity__line")!, "img", { name: "Waiting" });
    expect(queryByText(view(), /^Asking /)).toBeNull();
    expect(queryByText(view(), "Fix the bug")).toBeNull();
  });

  it("keeps a request without an answer out of the steps also after its call returned", async () => {
    const found = run({ status: "waiting", endedAt: undefined, needsOk: true });
    runs = [found];
    const returned = { ...tool("ask-lode", "ask_agent", { action: "start", agent: "lode@Thinhs-MacBook", message: "Fix the bug", mode: "async" }), result: { text: '{"status":"waiting"}' } };
    details = { n2: detail(found, { steps: { items: [round(tool("t1", "bash", { command: "ls" })), round(returned)], live: null } }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => expect(view().querySelector(".yp-activity__label")?.textContent).toBe("Needs your OK · 1 tool call"));
    expect(queryByText(view(), /^Asking /)).toBeNull();
  });

  it("keeps a request without an answer out of an earlier activity line", async () => {
    const found = run({ status: "waiting", endedAt: undefined, needsOk: true });
    runs = [found];
    const returned = { ...tool("ask-lode", "ask_agent", { action: "start", agent: "lode@Thinhs-MacBook", message: "Fix the bug", mode: "async" }), result: { text: '{"status":"waiting"}' } };
    details = { n2: detail(found, { steps: { items: [round(tool("t1", "bash", { command: "ls" }), returned), { ...round(), id: "r2", parts: [{ type: "text" as const, text: "I asked Lode.", timestamp: 2 }] }], live: round(tool("t2", "bash", { command: "pwd" })) } }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    const lines = () => [...view().querySelectorAll(".yp-activity__label")].map((line) => line.textContent);
    await waitFor(() => expect(lines()).toEqual(["Worked · 1 tool call", "Needs your OK · 1 tool call"]));
  });

  it("hides the status check of a waiting request, and keeps other calls", async () => {
    const found = run({ status: "waiting", endedAt: undefined, needsOk: true });
    runs = [found];
    const asked = { ...tool("ask-lode", "ask_agent", { action: "start", agent: "lode@Thinhs-MacBook", message: "Fix the bug", mode: "async" }), result: { text: '{"status":"waiting","runId":"pending-1"}' } };
    const listed = tool("l1", "ask_agent", { action: "list" });
    const checked = tool("s1", "ask_agent", { action: "status", runId: "pending-1", wait: true });
    const other = tool("s2", "ask_agent", { action: "status", runId: "other-1" });
    // A refused resume names the busy run in its error. That run does not wait for the user.
    const refused = { ...tool("r1", "ask_agent", { action: "resume", runId: "other-1", message: "And water?" }), result: { text: '{"isError":true,"error":"That conversation is still working (run other-1)."}' } };
    details = { n2: detail(found, { steps: { items: [round(tool("t1", "bash", { command: "ls" }), asked, listed, checked, refused, other)], live: null } }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => expect(view().querySelector(".yp-activity__label")?.textContent).toBe("Needs your OK · 1 tool call"));
    fireEvent.click(view().querySelector(".yp-activity__line")!);
    await waitFor(() => getByText(view(), "list"));
    // The check of the earlier run stays. The check of the waiting request does not.
    expect(getAllByText(view(), "status")).toHaveLength(1);
  });

  it("shows the wait for a run whose steps this computer does not have", async () => {
    const found = run({ status: "waiting", endedAt: undefined, needsOk: true });
    runs = [found];
    details = { n2: detail(found, { steps: { items: [], live: null } }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => expect(view().querySelector(".yp-activity__label")?.textContent).toBe("Needs your OK"));
  });
});

// Web seam, listed under Testing Decisions of ALG-1139.
describe("Agent Conversations hop limit", () => {
  const link = () => queryByRole(panel(), "link", { name: "Change in Settings" });

  it.each([
    ["the owner of a single-user gateway", { multiUser: false }, "/settings/agent-conversations"],
    ["a superadmin", { multiUser: true, user: { id: "conversations", role: "superadmin" } }, "/settings/admin/agent-conversations"],
    ["an admin", { multiUser: true, user: { id: "conversations", role: "admin" } }, null],
    ["a member", { multiUser: true, user: { id: "conversations", role: "user" } }, null],
  ] as const)("shows the limit to %s, with the link only when it can change it", async (_who, capabilities, href) => {
    setCapabilitiesForTests({ ...capabilities, extensions: { agentConversations: true } });
    signedIn.role = "user" in capabilities ? capabilities.user.role : undefined;
    mount();
    await openList();
    await waitFor(() => getByText(panel(), "3 hops per pair of agents in a conversation."));
    expect(link()?.getAttribute("href") ?? null).toBe(href);
  });

  it.each([
    ["single-user owner", { multiUser: false }],
    ["superadmin", { multiUser: true, user: { id: "conversations", role: "superadmin" } }],
  ] as const)("gives a %s no link while Agent Conversations is off and a run still works", async (_who, capabilities) => {
    setCapabilitiesForTests(capabilities);
    signedIn.role = "user" in capabilities ? capabilities.user.role : undefined;
    runs = [run({ callerAgentId: "pom", status: "working", endedAt: undefined })];
    mount();
    await openList();
    await waitFor(() => getByText(panel(), "3 hops per pair of agents in a conversation."));
    expect(link()).toBeNull();
  });

  it("keeps the gateway of a linked chat in the link of a superadmin", async () => {
    chatAgent = "pom@Studio";
    mount();
    await openList();
    await waitFor(() => expect(link()?.getAttribute("href")).toBe("/settings/admin/agent-conversations?gateway=Studio"));
  });

  it("says one hop, and shows no line for a gateway that sends no limit", async () => {
    askableLimit = 1;
    mount();
    await openList();
    await waitFor(() => getByText(panel(), "1 hop per pair of agents in a conversation."));
    dispose!();
    container.replaceChildren();
    askableLimit = undefined;
    mount();
    await openList();
    await waitFor(() => getByText(panel(), "Pom can ask"));
    expect(panel().textContent).not.toContain("per pair of agents");
  });

  it.each([
    [3, 3, "Hop 3 of 3 with Iris · last hop"],
    [3, 4, "Hop 3 of 4 with Iris"],
  ])("marks hop %i of %i", async (hop, hopLimit, text) => {
    const found = run({ hop });
    runs = [found];
    details = { n2: detail(found, { hopLimit }) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByText(view(), text));
  });
});

describe("Agent Conversations panel link and titles", () => {
  it("links to all runs of the agent, also without runs this week", async () => {
    mount();
    await openList();
    await waitFor(() => getByText(panel(), /No agent conversations this week/));
    expect(getByRole(panel(), "link", { name: "All of Pom's runs" }).getAttribute("href")).toBe("/agent-conversations?view=runs&agent=pom");
  });

  it("links to all runs of a linked agent with its gateway suffix", async () => {
    chatAgent = "pom@Mac-Studio";
    mount();
    await openList();
    await waitFor(() => getByText(panel(), /No agent conversations this week/));
    expect(getByRole(panel(), "link", { name: "All of Pom's runs" }).getAttribute("href")).toBe("/agent-conversations?view=runs&agent=pom%40Mac-Studio");
  });

  it("opens the conversation of a run of a linked agent with its gateway", async () => {
    chatAgent = "pom@Mac-Studio";
    const found = run({ agentId: "lode@Mac-Studio", callerAgentId: "pom@Mac-Studio", name: "Lode" });
    runs = [found];
    details = { n2: detail(found) };
    mount();
    await openList();
    const view = await openRow("n2", "Lode");
    await waitFor(() => expect(getByRole(view(), "link", { name: "Open conversation" }).getAttribute("href"))
      .toBe(`/agent-conversations/${found.conversationId}?run=n2&gateway=Mac-Studio`));
  });

  it("shows the conversation title in a row, and the first line of the request without one", async () => {
    runs = [
      run({ id: "a", origin: { kind: "chat", agentId: "iris", conversation: "main", request: "Roadmap check\nmore", title: "Plan the roadmap" } }),
      run({ id: "b", startedAt: Date.now() - 600_000 }),
    ];
    mount();
    await openList();
    await waitFor(() => expect(row("a")).toBeTruthy());
    expect(row("a").textContent).toContain("· Plan the roadmap");
    expect(row("b").textContent).toContain("· Roadmap check");
    expect(row("b").textContent).not.toContain("more");
  });
});

// ALG-1146: the approved seam is component tests on rendered screens with a mocked API (issue "Testing Decisions").
describe("Agent Conversations run files", () => {
  const md = { fileId: "f-md", name: "rooms-checklist.md", size: 4096, mimeType: "text/markdown" };
  const txt = { fileId: "f-txt", name: "notes.txt", size: 512, mimeType: "text/plain" };

  async function openRun(patch: Partial<AgentRun>, extra: Partial<AgentRunDetail>) {
    const found = run(patch);
    runs = [found];
    details = { n2: detail(found, extra) };
    mount();
    await openList();
    const view = await openRow("n2", "Pom");
    await waitFor(() => getByText(view(), "Check the roadmap"));
    return view;
  }
  const part = (view: HTMLElement, selector: string) => view.querySelector<HTMLElement>(selector)!;
  const names = (scope: HTMLElement) => queryAllByRole(scope, "listitem").map((item) => item.textContent);

  it("shows request files in the request box and reply files below the reply, in order", async () => {
    const view = await openRun({}, { reply: "Done.", files: [md, txt], replyFiles: [txt] });
    const request = part(view(), ".agent-run-request");
    expect(names(request)).toEqual(["rooms-checklist.md4.0 KB", "notes.txt512 B"]);
    expect(names(part(view(), ".agent-run-outcome"))).toEqual(["notes.txt512 B"]);
  });

  it.each([
    [{ status: "failed", error: "Login expired." }, ["notes.txt512 B"]],
    [{ status: "stopped" }, []],
    [{ status: "working", endedAt: undefined }, []],
  ] as const)("shows reply files by run status: %o", async (patch, expected) => {
    const view = await openRun(patch, { files: [md], replyFiles: [txt] });
    expect(names(part(view(), ".agent-run-request"))).toEqual(["rooms-checklist.md4.0 KB"]);
    const outcome = view().querySelector<HTMLElement>(".agent-run-outcome");
    expect(outcome ? names(outcome) : []).toEqual(expected);
  });

  it("shows no file row for a run without files", async () => {
    const view = await openRun({}, { reply: "Done.", files: [] });
    expect(queryByRole(view(), "list", { name: "Files" })).toBeNull();
  });

  it("downloads a text file, and keeps a file that was not copied as plain text with an escaped name", async () => {
    const lost = { name: "a\u202Egpj.exe", size: 10, mimeType: "application/octet-stream" };
    const view = await openRun({}, { reply: "Done.", files: [md, lost] });
    const chip = getByRole(view(), "button", { name: "Download rooms-checklist.md, 4.0 KB" });
    expect(chip.title).toBe("rooms-checklist.md");
    const downloads: [string | null, boolean][] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push([this.getAttribute("href"), this.hasAttribute("download")]);
    });
    fireEvent.click(chip);
    expect(downloads).toEqual([["/api/media/download/f-md", true]]);
    click.mockRestore();
    const request = part(view(), ".agent-run-request");
    expect(names(request)[1]).toBe("a\\u202Egpj.exeNot copied");
    expect(getByTitle(request, "a\\u202Egpj.exe").closest("a, button")).toBeNull();
  });

  it.each(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"])("opens %s in the viewer, and Escape returns to the chip", async (mimeType) => {
    const view = await openRun({}, { reply: "Done.", replyFiles: [{ fileId: "f-1", name: "shot", size: 4096, mimeType }] });
    const chip = getByRole(view(), "button", { name: "Open shot, 4.0 KB" });
    fireEvent.click(chip);
    const viewer = await waitFor(() => getByRole(document.body, "dialog", { name: "shot" }));
    expect(getByRole(viewer, "link", { name: "Download" }).getAttribute("href")).toBe("/api/media/download/f-1");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(queryByRole(document.body, "dialog", { name: "shot" })).toBeNull());
    expect(document.activeElement).toBe(chip);
    getByRole(container, "region", { name: "Pom’s run" });
  });

  it("keeps the focus on a chip when a live run is read again", async () => {
    const png = { fileId: "f-png", name: "shot.png", size: 4096, mimeType: "image/png" };
    const found = run({ status: "working", endedAt: undefined });
    const view = await openRun(found, { files: [png] });
    const chip = getByRole(view(), "button", { name: "Open shot.png, 4.0 KB" });
    chip.focus();
    details = { n2: detail(found, { task: "Read again", files: [{ ...png }] }) };
    await waitFor(() => getByText(view(), "Read again"), { timeout: 4500 });
    expect(document.activeElement).toBe(chip);
  }, 10_000);
});

describe("Open conversation", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { queueMicrotask(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
      unobserve() {}
      disconnect() {}
    });
  });

  it("links the reply and the run detail to the page of the conversation", async () => {
    runs = [lode({ callerAgentId: "pom", toolCallId: "ask-lode", handedOff: true })];
    summaries = [{ id: "c1", startedAt: 1_000, endedAt: 1_101_000, agents: 5, working: 0, runs: 5 }];
    details = { n3: { ...runs[0]!, hopLimit: 3, steps: { items: [], live: null } } };
    feed = [{ id: "a1", role: "assistant", text: "I asked Lode.", timestamp: 1, toolCallCount: 1, hasTrace: true }];
    mount();
    const link = await waitFor(() => getByRole(container, "link", { name: "Open conversation" }));
    expect(link.getAttribute("href")).toBe("/agent-conversations/c1");
    expect(link.parentElement!.textContent).toContain("Done in 18:20 · 5 agents · 5 runs");
    fireEvent.click(container.querySelector<HTMLButtonElement>(".feed-asked button")!);
    await waitFor(() => expect(getAllByRole(container, "link", { name: "Open conversation" }).map((item) => item.getAttribute("href")))
      .toContain("/agent-conversations/c1?run=n3"));
  });

  it("links the reply of a linked agent to the conversation with its gateway", async () => {
    chatAgent = "pom@studio";
    runs = [lode({ callerAgentId: "pom@studio", toolCallId: "ask-lode", handedOff: true })];
    summaries = [{ id: "c1", startedAt: 1_000, agents: 2, working: 1, runs: 2 }];
    feed = [{ id: "a1", role: "assistant", text: "I asked Lode.", timestamp: 1, toolCallCount: 1, hasTrace: true }];
    mount();
    const link = await waitFor(() => getByRole(container, "link", { name: "Open conversation" }));
    expect(link.getAttribute("href")).toBe("/agent-conversations/c1?gateway=studio");
  });
});

// Seam of the Testing Decisions of ALG-1166 (spec approved by Pom on the issue).
describe("Agent Conversations off", () => {
  const panelButton = () => queryByRole(container, "button", { name: /^Agent Conversations/ });
  const off = () => setCapabilitiesForTests({ multiUser: true, user: { id: "conversations", role: "superadmin" } });
  const read = async (part: string) => {
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => decodeURIComponent(String(url)).includes(part))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { queueMicrotask(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
      unobserve() {}
      disconnect() {}
    });
    feed = [{ id: "a1", role: "assistant", text: "I asked Lode.", timestamp: 1, toolCallCount: 1, hasTrace: true }];
    summaries = [{ id: "c1", startedAt: 1_000, endedAt: 2_000, agents: 2, working: 0, runs: 1 }];
  });
  const past = () => lode({ callerAgentId: "pom", toolCallId: "ask-lode", handedOff: true });

  it("has no panel without a live run, and a past run keeps its conversation link", async () => {
    off();
    runs = [past()];
    mount();
    await waitFor(() => getByRole(container, "link", { name: "Open conversation" }));
    await read("/agent-runs?");
    expect(panelButton()).toBeNull();
    // The run card opens no panel. It opens one again when the feature is on, without a new mount.
    const card = () => queryByRole(container, "button", { name: /Lode/ });
    expect(card()).toBeNull();
    setCapabilitiesForTests({ multiUser: true, user: { id: "conversations", role: "superadmin" }, extensions: { agentConversations: true } });
    await waitFor(() => expect(card()).toBeTruthy());
    expect(panelButton()).toBeTruthy();
  });

  it("keeps the panel while a run works, and takes its button away after that", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      off();
      runs = [run({ callerAgentId: "pom", status: "working", endedAt: undefined })];
      mount();
      await openList();
      runs = [run({ callerAgentId: "pom" })];
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(() => expect(panelButton()).toBeNull());
      expect(queryByRole(container, "region", { name: "Agent Conversations" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the panel of a linked chat that is off, although this computer is on", async () => {
    chatAgent = "pom@Mac-Studio";
    linkedCapabilities = {};
    mount();
    await read("Mac-Studio/api/capabilities");
    await read("/agent-runs?");
    expect(panelButton()).toBeNull();
  });

  it("keeps the panel of a linked chat that is on, although this computer is off", async () => {
    off();
    chatAgent = "pom@Mac-Studio";
    mount();
    await read("Mac-Studio/api/capabilities");
    await read("/agent-runs?");
    expect(panelButton()).toBeTruthy();
  });

  it("hides nothing while the linked gateway does not answer", async () => {
    off();
    chatAgent = "pom@Mac-Studio";
    linkedCapabilities = 502;
    mount();
    await read("Mac-Studio/api/capabilities");
    await read("/agent-runs?");
    expect(panelButton()).toBeTruthy();
  });
});
