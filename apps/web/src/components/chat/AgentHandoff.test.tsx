import { fireEvent, getByRole, getByText, queryByRole, queryByText, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSignal, type ComponentProps } from "solid-js";
import type { AgentRun, FeedDetail, FeedItem, FeedLive, FeedToolCall } from "@mage/shared/types";
import { createFeedDetails, FeedTranscript } from "./FeedTranscript";
import { createFeedWindow } from "./feed-window";
import { AgentsWorkingLine } from "./AgentHandoff";
import { createAppViews } from "./appViews";
import type { AgentRunMaps } from "./Activity";

let root: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  dispose?.();
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const run = (patch: Partial<AgentRun> = {}): AgentRun => ({
  id: "run-pom", conversationId: "c1", parentRunId: null, agentId: "pom", name: "Pom", callerAgentId: "iris",
  callerName: "Iris", toolCallId: "ask-pom", origin: { kind: "chat", agentId: "iris", conversation: "main", request: "r" },
  task: "Check the roadmap", status: "done", waits: [], startedAt: 1_000, endedAt: 63_000, hop: 1, handedOff: true, ...patch,
});
const maps = (...runs: AgentRun[]): AgentRunMaps => ({
  byCall: () => new Map(runs.map((item) => [item.toolCallId, item])),
  byId: () => new Map(runs.map((item) => [item.id, item])),
});
const call = (mode: "sync" | "async", status: FeedToolCall["status"] = "done"): FeedToolCall => ({
  id: "ask-pom", name: "ask_agent", status, isError: false,
  arguments: { action: "start", agent: "pom", message: "Check the roadmap", mode },
});
const answer = (calls: number): FeedItem => ({ id: "a1", role: "assistant", text: "I asked Pom.", timestamp: 70_000, toolCallCount: calls, hasTrace: true });

function mount(extra: Partial<ComponentProps<typeof FeedTranscript>>, calls: FeedToolCall[] = []) {
  let feed!: ReturnType<typeof createFeedWindow>;
  dispose = render(() => {
    feed = createFeedWindow(async () => ({ items: [], hasBefore: false, hasAfter: false, live: null }));
    const details = createFeedDetails(async (): Promise<FeedDetail> => ({ id: "a1", timestamp: 70_000, text: "I asked Pom.", reasoning: [], toolCalls: calls }), () => {});
    const appViews = createAppViews(() => "iris", () => []);
    return <FeedTranscript feed={feed} details={details} agentId="iris" agentName="Iris" mode="simple" appViews={appViews}
      sessionId="iris" sending={false} onUserMessage={async () => {}} {...extra} />;
  }, root);
  let seq = 0;
  return (items: FeedItem[], live: FeedLive | null = null) =>
    feed.onFrame({ type: "feed_snapshot", seq: ++seq, agentId: "iris", hasBefore: false, items, live });
}

const asked = () => root.querySelector<HTMLElement>(".feed-asked li");

it.each([
  ["working", { status: "working", startedAt: Date.now() - 65_000, endedAt: undefined }, "Working", /^1:0\d$/],
  ["waiting", { status: "waiting", waitingFor: [{ runId: "a", agentId: "lode", name: "Lode" }, { runId: "b", agentId: "sam", name: "Sam" }] }, "Waiting", "Waiting for Lode, Sam"],
  ["done", {}, "Done", "Done in 1:02"],
  ["failed", { status: "failed" }, "Failed", "Failed"],
  ["stopped", { status: "stopped" }, "Stopped", "Stopped"],
] as const)("shows an Asked row for a %s run after the reply text", async (_name, patch, glyph, status) => {
  mount({ agentRuns: maps(run(patch as Partial<AgentRun>)) }, [call("async")])([answer(1)]);
  const row = await waitFor(() => { expect(asked()).toBeTruthy(); return asked()!; });
  expect(row.textContent).toContain("Asked Pom · Check the roadmap");
  expect(getByRole(row, "img", { name: glyph })).toBeTruthy();
  expect(getByText(row, status)).toBeTruthy();
  const text = getByText(root, "I asked Pom.");
  expect(text.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(row.compareDocumentPosition(root.querySelector(".message-time")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("gives no Asked row to a run that the agent waited for", async () => {
  mount({ agentRuns: maps(run({ handedOff: undefined })) }, [call("sync")])([answer(1)]);
  await waitFor(() => expect(root.querySelector(".yp-activity")).toBeTruthy());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(asked()).toBeNull();
});

it.each([["async", true], ["sync", false]] as const)("while the turn runs, shows a row for an %s call: %s", async (mode, shown) => {
  const tool = call(mode, shown ? "done" : "running");
  mount({ agentRuns: maps(run({ status: "working", endedAt: undefined })) })([answer(1)],
    { runId: "t1", text: "", reasoning: [], toolCalls: [tool] });
  await waitFor(() => expect(root.querySelector(".yp-activity")).toBeTruthy());
  expect(!!asked()).toBe(shown);
});

const report = (patch = {}) => ({ run: "run-pom", agentId: "pom", name: "Pom", status: "done" as const,
  text: "No open blockers.\n\nLode fixed both.", endedAt: 63_000, ...patch });
const reports = (later: boolean, list = [report()]): FeedItem => ({
  id: "g1", role: "event", kind: "agent-reports", text: "", timestamp: 65_000,
  request: { id: "u1", text: "Get Rooms ready\nby Monday", later }, reports: list,
});
const reply: FeedItem = { id: "a2", role: "assistant", text: "Rooms is ready.", timestamp: 80_000, toolCallCount: 0 };
const toggle = () => root.querySelector<HTMLButtonElement>(".feed-report .feed-subagent-toggle")!;

it("opens a report to its full text and keeps it open after a live update", () => {
  const frame = mount({ agentRuns: maps(run()) });
  frame([reports(false), reply]);
  expect(toggle().textContent).toContain("Pom reported back · No open blockers.");
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  expect(queryByText(root, "Lode fixed both.")).toBeNull();
  fireEvent.click(toggle());
  expect(getByText(root, "Lode fixed both.")).toBeTruthy();
  frame([reports(true, [report(), report({ run: "run-connie", name: "Connie", text: "" })]), reply]);
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  const connie = root.querySelectorAll(".feed-report .feed-subagent-toggle")[1]!;
  expect(connie.textContent).toContain("Connie reported back");
  expect(connie.textContent).not.toContain("·");
});

it.each([
  [{ status: "failed", error: "Model quota exceeded", text: "" }, "Failed", "Pom failed · Model quota exceeded", "Model quota exceeded"],
  [{ status: "stopped", stoppedBy: "Thinh", text: "" }, "Stopped", "Pom was stopped", "Stopped by Thinh"],
] as const)("shows a %s report", (patch, glyph, summary, detail) => {
  mount({})([reports(false, [report(patch)])]);
  expect(getByRole(toggle(), "img", { name: glyph })).toBeTruthy();
  expect(toggle().textContent).toContain(summary);
  fireEvent.click(toggle());
  expect(getByText(root, detail, { selector: "p" })).toBeTruthy();
});

it("names the request above a finished reply when the user wrote something after it", () => {
  const onShowRequest = vi.fn();
  const frame = mount({ onShowRequest });
  frame([reports(true), reply], { runId: "t2", text: "Rooms", reasoning: [], toolCalls: [] });
  expect(queryByRole(root, "button", { name: /Reply to/ })).toBeNull();
  frame([reports(true), reply]);
  const link = getByRole(root, "button", { name: "Reply to Get Rooms ready" });
  expect(toggle().compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(link.compareDocumentPosition(getByText(root, "Rooms is ready.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(link);
  expect(onShowRequest).toHaveBeenCalledWith("u1");
});

it("shows no Reply to line without a later message", () => {
  mount({})([reports(false), reply]);
  expect(queryByRole(root, "button", { name: /Reply to/ })).toBeNull();
});

it("opens the list from the line above the message box", () => {
  const open = vi.fn();
  dispose = render(() => <AgentsWorkingLine working={[{ agentId: "pom", name: "Pom" }]} agentName="Iris" onOpen={open} />, root);
  fireEvent.click(getByRole(root, "button", { name: /Agent Conversations/ }));
  expect(open).toHaveBeenCalledTimes(1);
});

it("shows that the gateway of a live run is offline, and leaves a local row as it was", async () => {
  const startedAt = Date.now() - 65_000;
  const remote = run({ agentId: "pom@Mac-Studio", gateway: "Mac-Studio", status: "working", startedAt, endedAt: undefined });
  const local = run({ id: "run-connie", toolCallId: "ask-connie", agentId: "connie", name: "Connie", status: "working", startedAt, endedAt: undefined });
  const [runs, setRuns] = createSignal([{ ...remote, offlineSince: Date.now() }, local]);
  const agentRuns: AgentRunMaps = {
    byCall: () => new Map(runs().map((item) => [item.toolCallId, item])),
    byId: () => new Map(runs().map((item) => [item.id, item])),
  };
  mount({ agentRuns }, [call("async"), { ...call("async"), id: "ask-connie" }])([answer(2)]);
  const rows = () => root.querySelectorAll<HTMLElement>(".feed-asked li");
  await waitFor(() => expect(rows()).toHaveLength(2));
  const [pom, connie] = rows() as unknown as [HTMLElement, HTMLElement];
  expect(getByRole(pom, "img", { name: "Offline" })).toBeTruthy();
  expect(getByText(pom, "Mac-Studio is offline")).toBeTruthy();
  expect(pom.textContent).toContain("Asked Pom · Check the roadmap");
  expect(queryByText(pom, /^1:0\d$/)).toBeNull();
  expect(getByRole(connie, "img", { name: "Working" })).toBeTruthy();
  expect(getByText(connie, /^1:0\d$/)).toBeTruthy();

  setRuns([remote, local]);
  expect(getByRole(rows()[0]!, "img", { name: "Working" })).toBeTruthy();
  expect(getByText(rows()[0]!, /^1:0\d$/)).toBeTruthy();
});

it.each(["working", "waiting"] as const)("says Needs your OK on the Asked row of a %s run that waits for the user", async (status) => {
  mount({ agentRuns: maps(run({ status, endedAt: undefined, needsOk: true, waitingFor: [{ runId: "a", agentId: "lode", name: "Lode" }] })) }, [call("async")])([answer(1)]);
  const row = await waitFor(() => { expect(asked()).toBeTruthy(); return asked()!; });
  expect(getByRole(row, "img", { name: "Waiting" })).toBeTruthy();
  expect(getByText(row, "Needs your OK")).toBeTruthy();
  expect(queryByText(row, "Waiting for Lode")).toBeNull();
});
