// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Suspense } from "solid-js";
import { createMemoryHistory, MemoryRouter, Route } from "@solidjs/router";
import { fireEvent, getByRole, getByText, queryByRole, queryByText, waitFor, within } from "@testing-library/dom";
import type { FeedDetail, FeedItem, FullHistoryMessage, ScheduleRun, ScheduleRunTrace as RunTrace } from "@mage/shared/types";
import { activityDisclosure } from "../components/chat/activity-test-utils";
import { ToolbarOnlyShell } from "../components/ChatView.test-shell";
import { clearCached } from "../api/cache";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";

const staff = vi.hoisted(() => ({ loggedIn: false, user: { id: "staff", role: "admin" } }));
vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: staff.loggedIn ? { user: staff.user } : null }) }));
const mocks = vi.hoisted(() => ({
  trace: vi.fn(), runs: vi.fn(), schedules: vi.fn(), runNow: vi.fn(),
  window: vi.fn(), detail: vi.fn(), teamWindow: vi.fn(), teamDetail: vi.fn(), agent: vi.fn(), calls: vi.fn(),
  agents: vi.fn(), capabilities: vi.fn(), agentRuns: vi.fn(), stopRun: vi.fn(),
}));
vi.mock("../api/schedules", async (original) => ({
  ...(await original<typeof import("../api/schedules")>()),
  fetchScheduleRunTrace: mocks.trace, fetchScheduleRuns: mocks.runs, fetchSchedules: mocks.schedules, runScheduleNow: mocks.runNow, stopScheduleRun: mocks.stopRun,
}));
vi.mock("../api/agent-runs", async (original) => ({
  ...(await original<typeof import("../api/agent-runs")>()), fetchAgentRuns: mocks.agentRuns,
}));
vi.mock("../api/feed", async (original) => ({
  ...(await original<typeof import("../api/feed")>()),
  fetchRunWindow: mocks.window, fetchRunDetail: mocks.detail, fetchTeamRunWindow: mocks.teamWindow, fetchTeamRunDetail: mocks.teamDetail,
}));
vi.mock("../api/agents", async (original) => ({ ...(await original<typeof import("../api/agents")>()), fetchAgent: mocks.agent, fetchAgents: mocks.agents }));
vi.mock("../api/gateway", async (original) => ({ ...(await original<typeof import("../api/gateway")>()), fetchGatewayCapabilities: mocks.capabilities }));
vi.mock("../api/webhooks", async (original) => ({ ...(await original<typeof import("../api/webhooks")>()), fetchWebhookCalls: mocks.calls }));

import { FeedRunPage, JobRunPage } from "./RunPage";

const JOB_URL = "/agents/agent%2Fa/schedules/job%2Fb/runs/run%2Fc";
const messages: FullHistoryMessage[] = [
  { role: "system", timestamp: 0, content: [{ type: "text", text: "System instructions" }] },
  { role: "user", timestamp: 1, content: [{ type: "text", text: "Send digest" }] },
  { role: "assistant", timestamp: 2, content: [
    { type: "thinking", thinking: "Check the source first" },
    { type: "text", text: "Checking sources" },
    { type: "toolCall", id: "tool-1", name: "bash", arguments: { command: "echo digest", timeout: 12, cwd: "/workspace" } },
  ] },
  { role: "toolResult", timestamp: 3, toolCallId: "tool-1", toolName: "bash", isError: false, content: [{ type: "text", text: "digest result" }] },
  { role: "assistant", timestamp: 4, content: [{ type: "thinking", thinking: "Now summarize" }, { type: "text", text: "Final **digest**" }, { type: "text", text: "Second paragraph" }] },
];
const record = (patch: Partial<ScheduleRun> = {}): ScheduleRun => ({
  id: "run/c", jobId: "job/b", agentId: "agent/a", firedAt: "2026-10-05T08:00:00Z", startedAt: "2026-10-05T08:00:00Z",
  finishedAt: "2026-10-05T08:01:04Z", status: "ok", runKind: "woke_agent", prompt: "Send digest", storageOwnerId: null, ...patch,
});
const trace = (patch: Partial<ScheduleRun> = {}, list: FullHistoryMessage[] = messages): RunTrace => ({ run: record(patch), messages: list });
const running = (patch: Partial<ScheduleRun> = {}) => ({ status: "running" as const, finishedAt: undefined, ...patch });

let root: HTMLElement;
let dispose: (() => void) | undefined;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function show(url: string, history = createMemoryHistory()) {
  history.set({ value: url });
  dispose = render(() => <Suspense><MemoryRouter history={history} root={ToolbarOnlyShell}>
    <Route path="/agents/:agentId/schedules/:jobId/runs/:runId" component={JobRunPage} />
    <Route path="/agents/:agentId/schedules/:jobId/runs" component={() => <h1>Run history page</h1>} />
    <Route path="/agents/:agentId/webhooks/:name/runs" component={() => <h1>Webhook history page</h1>} />
    <Route path="/chat/:agentId" component={() => {
      const run = new URLSearchParams(history.get().split("?")[1]).get("run")!;
      const agentId = decodeURIComponent(history.get().split("?")[0]!.split("/")[2]!);
      return <FeedRunPage agentId={agentId} run={run} />;
    }} />
  </MemoryRouter></Suspense>, root);
  return history;
}
const heading = () => getByRole(root, "heading", { level: 1 });
const page = () => root.querySelector<HTMLElement>("main.run-page")!;

beforeEach(() => {
  staff.loggedIn = false;
  root = document.createElement("div");
  document.body.appendChild(root);
  setCapabilitiesForTests({ extensions: { scheduler: true }, enableCronMonitoring: true });
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.trace.mockResolvedValue(trace());
  mocks.schedules.mockResolvedValue([{ id: "job/b", name: "Bank sync", enabled: true, schedule: { cron: "0 7 * * *", tz: "UTC" }, payload: { message: "Send digest" }, createdAt: 0 }]);
  mocks.runs.mockResolvedValue([]);
  mocks.agent.mockResolvedValue({ id: "agent/a", name: "Pif", role: "Bookkeeper" });
  mocks.window.mockResolvedValue({ items: [], hasBefore: false, hasAfter: false, live: null, run: { name: "x", surface: "job", startedAt: 0 } });
  mocks.detail.mockRejectedValue(new Error("no detail"));
  mocks.agentRuns.mockResolvedValue({ items: [] });
  mocks.teamWindow.mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
  mocks.calls.mockReset().mockResolvedValue([]);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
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
  dispose = undefined;
  root.remove();
  resetCapabilitiesForTests();
  clearCached();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("job run page", () => {
  it("draws the job name, plain-words status, start time and duration, with the prompt once in a closed row", async () => {
    show(JOB_URL);
    await waitFor(() => expect(heading().textContent).toBe("Bank sync"));
    const meta = root.querySelector(".run-meta")!;
    expect(meta.textContent).toMatch(/^Done.*Mon 5 Oct, \d\d:\d\d.*1m 4s$/);
    const nav = getByRole(root, "navigation", { name: "Breadcrumb" });
    expect(nav.textContent).toBe("PifJobsRun history");
    expect(within(nav).getByRole("link", { name: "Pif" }).getAttribute("href")).toBe("/chat/agent%2Fa");
    expect(within(nav).getByRole("link", { name: "Jobs" }).getAttribute("href")).toBe("/chat/agent%2Fa?panel=jobs");
    expect(within(nav).getByRole("link", { name: "Run history" }).getAttribute("href")).toBe(
      "/agents/agent%2Fa/schedules/job%2Fb/runs",
    );
    const prompt = getByText(root, "Prompt").closest("details")!;
    expect(prompt.open).toBe(false);
    expect(within(prompt).getByText("sent to Pif")).toBeTruthy();
    expect(prompt.querySelector("pre")!.textContent).toBe("Send digest");
    // The prompt is the first user message of the saved chat. It is not drawn again below.
    expect(root.querySelectorAll(".message.user")).toHaveLength(0);
    expect(root.textContent).not.toContain("Error · woke_agent");
    expect(root.textContent).not.toContain("Run trace");
  });
});

it("opens at the top and follows updates only within 64 pixels of the bottom", async () => {
  vi.useFakeTimers();
  mocks.trace.mockResolvedValue(trace(running(), messages.slice(0, 4)));
  show(JOB_URL);
  await vi.advanceTimersByTimeAsync(0);
  let height = 1_000;
  Object.defineProperties(page(), {
    scrollHeight: { get: () => height }, clientHeight: { value: 200 }, scrollTop: { writable: true, value: 0 },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(page().scrollTop).toBe(0);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(page().scrollTop).toBe(0);
  page().scrollTop = 500;
  fireEvent.scroll(page());
  await vi.advanceTimersByTimeAsync(2_000);
  expect(page().scrollTop).toBe(500);
  page().scrollTop = 736;
  fireEvent.scroll(page());
  mocks.trace.mockImplementationOnce(async () => {
    height = 1_400;
    return trace();
  });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(page().scrollTop).toBe(1_400);
  expect(getByText(root, "digest", { selector: "strong" })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(mocks.trace).toHaveBeenCalledTimes(4);
});

it("keeps the previous answer through a failed poll and retries without overlapping reads", async () => {
  vi.useFakeTimers();
  let reject!: (error: Error) => void;
  mocks.trace.mockResolvedValueOnce(trace(running()))
    .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }))
    .mockResolvedValueOnce(trace());
  show(JOB_URL);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(mocks.trace).toHaveBeenCalledTimes(2);
  reject(new Error("Gateway timed out"));
  await vi.advanceTimersByTimeAsync(0);
  expect(getByRole(root, "alert").textContent).toBe("Gateway timed out");
  expect(getByText(root, "digest", { selector: "strong" })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(queryByRole(root, "alert")).toBeNull();
  expect(getByText(root, "Done")).toBeTruthy();
});

it.each([403, 404])("shows the unavailable state when the job trace returns %s", async (status) => {
  mocks.trace.mockRejectedValue(Object.assign(new Error("unavailable"), { status }));
  show(JOB_URL);
  await waitFor(() => getByRole(root, "heading", { name: "This run isn’t available" }));
  expect(within(getByRole(root, "navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Jobs" }).getAttribute("href")).toBe(
    "/chat/agent%2Fa?panel=jobs",
  );
  expect(queryByRole(root, "button", { name: "Try again" })).toBeNull();
});

it("retries a failed first read from the error state", async () => {
  mocks.trace.mockRejectedValueOnce(Object.assign(new Error("Full history unavailable"), { status: 503 }));
  show(JOB_URL);
  await waitFor(() => getByRole(root, "heading", { name: "Couldn’t load this run" }));
  fireEvent.click(getByRole(root, "button", { name: "Try again" }));
  await waitFor(() => getByRole(root, "heading", { name: "Bank sync" }));
  expect(mocks.trace).toHaveBeenCalledTimes(2);
});

it.each([
  { extensions: { scheduler: true }, enableCronMonitoring: false },
  { extensions: { scheduler: false }, enableCronMonitoring: true },
])("does not read a job trace when scheduler monitoring is unavailable", async (capabilities) => {
  setCapabilitiesForTests(capabilities);
  show(JOB_URL);
  await waitFor(() => getByRole(root, "heading", { name: "This run isn’t available" }));
  await settle();
  expect(getByText(root, "enableCronMonitoring")).toBeTruthy();
  expect(mocks.trace).not.toHaveBeenCalled();
});

it.each([
  { runKind: "silent_tick", status: "ok", notice: "The check script ran and found nothing new" },
  { runKind: "script_only", status: "ok", notice: "This run did not invoke the agent." },
  { runKind: "script_only", status: "error", notice: "The check script failed" },
] as const)("shows check output and skips the conversation on $runKind ($status)", async ({ runKind, status, notice }) => {
  mocks.trace.mockResolvedValue(trace({ runKind, status, gateOutput: "Check result", error: "Exit failure", exitCode: 2 }));
  show(JOB_URL);
  await waitFor(() => getByText(root, new RegExp(notice.replaceAll(".", "\\."))));
  expect(getByText(root, "exit code 2")).toBeTruthy();
  const output = getByText(root, "Check script output").closest("details")!;
  expect(output.open).toBe(true);
  expect(within(output).getByText(status === "error" ? "Exit failure" : "Check result")).toBeTruthy();
  expect(queryByText(root, "Conversation")).toBeNull();
});

it("replaces a job event URL with its record URL", async () => {
  vi.stubGlobal("navigation", { currentEntry: { index: 1 }, entries: () => [{ sameDocument: true }, { sameDocument: true }] });
  const key = "job:job/b:1";
  mocks.runs.mockResolvedValue([record({ sessionId: key })]);
  const history = createMemoryHistory();
  history.set({ value: "/agents/agent%2Fa/schedules/job%2Fb/runs", replace: true });
  show(`/chat/agent%2Fa?run=${encodeURIComponent(key)}`, history);
  await waitFor(() => expect(history.get()).toBe(JOB_URL));
  expect(mocks.window).not.toHaveBeenCalled();
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Back" })));
  await waitFor(() => getByRole(root, "heading", { name: "Run history page" }));
});

const input = { id: "m_1", role: "user", sender: "Bank notification", timestamp: 1, text: "Run input\n\nAttachments: receipt.png" } satisfies FeedItem;
const answer = { id: "m_2", role: "assistant", timestamp: 2, text: "Run answer", toolCallCount: 0 } satisfies FeedItem;
const windowFor = (status?: "done" | "aborted", surface: "job" | "webhook" = "webhook") => ({
  items: [input, answer], hasBefore: false, hasAfter: false, live: null, run: { name: "Bank notification", surface, startedAt: 1, status },
});

it("shows the feed-only job bookmark and keeps its input inline when the record is missing", async () => {
  mocks.window.mockResolvedValue(windowFor("done", "job"));
  show("/chat/agent%2Fa?run=job%3Ajob%2Fb%3A1");
  await waitFor(() => getByRole(root, "heading", { name: "Bank notification" }));
  expect(within(getByRole(root, "navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Jobs" }).getAttribute("href")).toBe(
    "/chat/agent%2Fa?panel=jobs",
  );
  expect(getByText(root, /Run input/)).toBeTruthy();
  expect(queryByText(root, "Prompt")).toBeNull();
  expect(queryByRole(root, "button", { name: /Run .* now/ })).toBeNull();
});

it("keeps webhook input only in Prompt and stops polling after the window reports a stop", async () => {
  vi.useFakeTimers();
  mocks.window.mockResolvedValueOnce(windowFor()).mockResolvedValue(windowFor("aborted"));
  show("/chat/agent%2Fa?run=webhook%3Abank%3A1");
  await vi.advanceTimersByTimeAsync(0);
  expect(getByText(root, "Running")).toBeTruthy();
  const prompt = getByText(root, "Prompt").closest("details")!;
  expect(prompt.querySelector("pre")?.textContent).toBe(input.text);
  expect(root.querySelector(".message.user")).toBeNull();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, /This run was stopped before it finished/)).toBeTruthy();
  expect(getByText(root, "Run answer")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(mocks.window).toHaveBeenCalledTimes(2);
});

it("shows the webhook Run history crumb while the run loads, decoding the name from the key", async () => {
  mocks.window.mockReturnValue(new Promise(() => {}));
  show(`/chat/agent%2Fa?run=${encodeURIComponent("webhook:build%2Fmain:x")}`);
  await waitFor(() => expect(getByRole(root, "navigation", { name: "Breadcrumb" }).textContent).toBe("PifWebhooksRun history"));
  const nav = getByRole(root, "navigation", { name: "Breadcrumb" });
  expect(within(nav).getByRole("link", { name: "Pif" }).getAttribute("href")).toBe("/chat/agent%2Fa");
  expect(within(nav).getByRole("link", { name: "Webhooks" }).getAttribute("href")).toBe("/chat/agent%2Fa?panel=webhooks");
  expect(within(nav).getByRole("link", { name: "Run history" }).getAttribute("href")).toBe(
    "/agents/agent%2Fa/webhooks/build%2Fmain/runs",
  );
});

it("links the Webhooks crumb of a linked agent's webhook run to its Webhooks panel", async () => {
  mocks.window.mockReturnValue(new Promise(() => {}));
  mocks.agents.mockResolvedValue([{ id: "pom@ams", name: "Pom", gateway: "ams" }]);
  show(`/chat/pom%40ams?run=${encodeURIComponent("webhook:bank:1")}`);
  await waitFor(() => expect(within(getByRole(root, "navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Webhooks" }).getAttribute("href")).toBe("/chat/pom%40ams?panel=webhooks"));
});

it.each([403, 404])("shows the webhook Run history crumb and button when the run returns %s", async (status) => {
  mocks.window.mockRejectedValue(Object.assign(new Error("unavailable"), { status }));
  show("/chat/agent%2Fa?run=webhook%3Abank%3A1");
  await waitFor(() => getByRole(root, "heading", { name: "This run isn’t available" }));
  const nav = getByRole(root, "navigation", { name: "Breadcrumb" });
  expect(nav.textContent).toBe("PifWebhooksRun history");
  expect(within(nav).getByRole("link", { name: "Run history" }).getAttribute("href")).toBe(
    "/agents/agent%2Fa/webhooks/bank/runs",
  );
  expect(getByText(root, "It may belong to someone else’s webhook, or the webhook was deleted.")).toBeTruthy();
  fireEvent.click(getByRole(root, "button", { name: "Run history" }));
  await waitFor(() => getByRole(root, "heading", { name: "Webhook history page" }));
});

it("shows a finished webhook run's duration from its matching call record", async () => {
  mocks.window.mockResolvedValue(windowFor("done"));
  mocks.calls.mockResolvedValue([
    { id: "c1", at: "2026-11-30T22:14:00.000Z", outcome: "done", finishedAt: "2026-11-30T22:14:46.000Z", run: "webhook:bank:1" },
  ]);
  show("/chat/agent%2Fa?run=webhook%3Abank%3A1");
  await waitFor(() => getByRole(root, "heading", { name: "Bank notification" }));
  await waitFor(() => expect(getByText(root, "46s")).toBeTruthy());
  expect(Array.from(root.querySelectorAll(".run-meta > span"), (span) => span.textContent)).toEqual([
    "Done", expect.any(String), "46s",
  ]);
  expect(mocks.calls).toHaveBeenCalledWith("agent/a", "bank", undefined);
});

it.each([
  ["no matching call", [{ id: "c2", at: "2026-11-30T22:14:00.000Z", outcome: "done", finishedAt: "2026-11-30T22:14:46.000Z", run: "webhook:other:1" }]],
  ["a matching call without finishedAt", [{ id: "c1", at: "2026-11-30T22:14:00.000Z", outcome: "done", run: "webhook:bank:1" }]],
]) ("omits the duration for a finished webhook run with %s", async (_name, calls) => {
  mocks.window.mockResolvedValue(windowFor("done"));
  mocks.calls.mockResolvedValue(calls);
  show("/chat/agent%2Fa?run=webhook%3Abank%3A1");
  await waitFor(() => getByRole(root, "heading", { name: "Bank notification" }));
  await waitFor(() => expect(mocks.calls).toHaveBeenCalled());
  expect(Array.from(root.querySelectorAll(".run-meta > span"), (span) => span.textContent)).toHaveLength(2);
});

it("renders a file-bearing call as an ordinary tool without an embedded app view", async () => {
  const call = {
    id: "map", name: "send_file", status: "done", isError: false,
    result: { text: "File sent", view: { server: "yoplai", tool: "send_file", resourceUri: "ui://yoplai/file-viewer", recordId: "orchard-file", file: { fileId: "orchard-map", filename: "orchard.png", mimeType: "image/png", size: 125 } } },
  } as const;
  const detail: FeedDetail = { id: "m_2", timestamp: 2, text: "Run answer", reasoning: [], toolCalls: [call], parts: [{ type: "tool", call }] };
  mocks.window.mockResolvedValue({ ...windowFor("done"), items: [input, { ...answer, toolCallCount: 1 }] });
  mocks.detail.mockResolvedValue(detail);
  show("/chat/agent%2Fa?run=webhook%3Abank%3A1");
  const activity = await waitFor(() => activityDisclosure(root, /Worked.*1 tool call/));
  fireEvent.click(activity);
  expect(getByText(root, "send_file")).toBeTruthy();
  expect(queryByText(root, "Loading view…")).toBeNull();
});

it("uses the Jobs action for Run now, disables it while pending and shows its error", async () => {
  const { ScheduleAlreadyRunningError } = await import("../api/schedules");
  let reject!: (error: Error) => void;
  mocks.runNow.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
  show(JOB_URL);
  const button = await waitFor(() => getByRole<HTMLButtonElement>(root, "button", { name: "Run Bank sync now" }));
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(mocks.runNow).toHaveBeenCalledWith("agent/a", "job/b", undefined);
  reject(new ScheduleAlreadyRunningError());
  await waitFor(() => expect(getByRole(root, "alert").textContent).toBe("Bank sync is already running."));
  await waitFor(() => expect(button.disabled).toBe(false));
});

it("keeps expanded Older chat activity and tool output open while live steps arrive", async () => {
  vi.useFakeTimers();
  mocks.trace.mockResolvedValueOnce(trace(running(), messages.slice(0, 4)))
    .mockResolvedValueOnce(trace(running(), structuredClone(messages)))
    .mockResolvedValueOnce(trace());
  show(JOB_URL);
  await vi.advanceTimersByTimeAsync(0);
  fireEvent.click(activityDisclosure(root, /Worked.*(?:step|tool call)/));
  fireEvent.click(activityDisclosure(root, /^bash$/));
  expect(getByText(root, "digest result", { selector: "pre" })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, "digest result", { selector: "pre" })).toBeTruthy();
  expect(getByText(root, "digest", { selector: "strong" })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, "Done")).toBeTruthy();
  expect(getByText(root, "digest result", { selector: "pre" })).toBeTruthy();
});

it("shows live activity before an assistant message is saved and updates it on each poll", async () => {
  vi.useFakeTimers();
  const active = (activity: string) => ({
    ...windowFor(), items: [input], live: { text: "", reasoning: [], toolCalls: [], activity },
  });
  mocks.window.mockResolvedValueOnce(active("Reading the statement"))
    .mockResolvedValueOnce(active("Reconciling payments"))
    .mockResolvedValueOnce(windowFor("done"));
  show("/chat/agent%2Fa?run=webhook%3Abank%3A1");
  await vi.advanceTimersByTimeAsync(0);
  expect(getByText(root, /Reading the statement/)).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, /Reconciling payments/)).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, "Run answer")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(mocks.window).toHaveBeenCalledTimes(3);
});

it("follows a scheduler job's Natural conversation through completion", async () => {
  vi.useFakeTimers();
  const key = "job:job/b:1791187200000";
  const active = (activity: string) => ({
    ...windowFor(undefined, "job"),
    items: [input],
    live: { text: "", reasoning: [], toolCalls: [], activity },
  });
  mocks.trace.mockResolvedValueOnce(trace(running({ sessionId: "scheduler:job/b:temporary" }), []))
    .mockResolvedValueOnce(trace(running({ sessionId: "scheduler:job/b:temporary" }), []))
    .mockResolvedValue(trace({ sessionId: key }, []));
  mocks.window.mockResolvedValueOnce(active("Reading the bank statement"))
    .mockResolvedValueOnce(active("Reconciling the ledger"))
    .mockResolvedValue(windowFor("done", "job"));
  mocks.detail.mockResolvedValue({ ...answer, reasoning: [], toolCalls: [] });

  show(JOB_URL);
  await vi.advanceTimersByTimeAsync(0);
  expect(getByText(root, "Running")).toBeTruthy();
  expect(getByText(root, /Reading the bank statement/)).toBeTruthy();
  expect(mocks.window).toHaveBeenLastCalledWith("agent/a", key, {}, expect.any(Number), expect.any(AbortSignal));

  await vi.advanceTimersByTimeAsync(1_999);
  expect(queryByText(root, /Reconciling the ledger/)).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(getByText(root, /Reconciling the ledger/)).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, "Done")).toBeTruthy();
  expect(getByText(root, "Run answer")).toBeTruthy();
  expect(mocks.detail).toHaveBeenLastCalledWith("agent/a", key, "m_2", expect.any(AbortSignal));

  await vi.advanceTimersByTimeAsync(6_000);
  expect(mocks.trace).toHaveBeenCalledTimes(3);
  expect(mocks.window).toHaveBeenCalledTimes(3);
});

it.each([
  { surface: "job", url: JOB_URL, traceReads: 2 },
  { surface: "webhook", url: "/chat/agent%2Fa?run=webhook%3Abank%3A1", traceReads: 0 },
] as const)("stops $surface polling when the running page closes", async ({ surface, url, traceReads }) => {
  vi.useFakeTimers();
  mocks.trace.mockResolvedValue(trace(running({ sessionId: "scheduler:job/b:temporary" }), []));
  mocks.window.mockResolvedValue(windowFor(undefined, surface));
  mocks.detail.mockResolvedValue({ ...answer, reasoning: [], toolCalls: [] });
  show(url);

  await vi.advanceTimersByTimeAsync(0);
  expect(getByText(root, "Running")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(mocks.window).toHaveBeenCalledTimes(2);
  expect(mocks.detail).toHaveBeenCalledTimes(1);
  expect(mocks.trace).toHaveBeenCalledTimes(traceReads);

  dispose?.();
  dispose = undefined;
  await vi.advanceTimersByTimeAsync(6_000);
  expect(mocks.window).toHaveBeenCalledTimes(2);
  expect(mocks.detail).toHaveBeenCalledTimes(1);
  expect(mocks.trace).toHaveBeenCalledTimes(traceReads);
});

it("shows the failure and error output of an Older chat tool call", async () => {
  mocks.trace.mockResolvedValue(trace({}, [
    messages[1]!,
    { role: "assistant", timestamp: 2, content: [{ type: "toolCall", id: "read", name: "read", arguments: { path: "/missing" } }] },
    { role: "toolResult", timestamp: 3, toolCallId: "read", toolName: "read", isError: true, content: [{ type: "text", text: "File missing" }] },
  ]));
  show(JOB_URL);
  fireEvent.click(await waitFor(() => activityDisclosure(root, /Worked.*1 tool call/)));
  const tool = activityDisclosure(root, "read");
  fireEvent.click(tool);
  expect(getByText(root, "File missing", { selector: "pre" })).toBeTruthy();
});

it("opens a Team job and loads its tool details through the Team feed", async () => {
  staff.loggedIn = true;
  setCapabilitiesForTests({ extensions: { scheduler: true }, enableCronMonitoring: true, multiUser: true });
  const key = "job:job/b:1";
  const call = { id: "total", name: "read", label: "Reading the ledger", status: "done", isError: false, result: { text: "Ledger total 42" } } as const;
  mocks.trace.mockResolvedValue(trace({ sessionId: key }, []));
  mocks.teamWindow.mockResolvedValueOnce({ items: [{ ...answer, toolCallCount: 1 }], hasBefore: true, hasAfter: false, live: null });
  mocks.teamWindow.mockResolvedValue({ items: [input], hasBefore: false, hasAfter: true, live: null });
  mocks.teamDetail.mockResolvedValue({ ...answer, toolCalls: [call], reasoning: [] });
  show(JOB_URL);
  fireEvent.click(await waitFor(() => activityDisclosure(root, /Worked.*1 (?:tool call|step)/)));
  fireEvent.click(activityDisclosure(root, "Reading the ledger"));
  expect(getByText(root, "Ledger total 42", { selector: "pre" })).toBeTruthy();
  fireEvent.click(getByRole(root, "button", { name: "Load earlier messages" }));
  await waitFor(() => expect(queryByRole(root, "button", { name: "Load earlier messages" })).toBeNull());
  expect(mocks.teamWindow).toHaveBeenLastCalledWith("agent/a", key, expect.any(Number), expect.any(AbortSignal), { before: "m_2" });
  expect(mocks.window).not.toHaveBeenCalled();
});

const LINKED_URL = "/agents/pif%40studio/schedules/job%2Fb/runs/run%2Fc";
const linkedKey = "job:job/b:1";
const linkedCall = { id: "total", name: "read", label: "Reading the ledger", status: "done", isError: false, result: { text: "Ledger total 42" } } as const;

/** The page of a run on the linked gateway `studio`, seen by the account that this gateway reports. */
function showLinked(run: Partial<ScheduleRun>, role = "admin") {
  mocks.agents.mockResolvedValue([{ id: "pif@studio", name: "Pif", gateway: "studio" }]);
  mocks.capabilities.mockResolvedValue({ extensions: { scheduler: true }, enableCronMonitoring: true, multiUser: true, user: { id: "alice", role } });
  mocks.trace.mockResolvedValue(trace({ sessionId: linkedKey, ...run }, []));
  show(LINKED_URL);
}

it.each([
  { kind: "private", storageOwnerId: "alice", role: "user" },
  { kind: "Team", storageOwnerId: null, role: "admin" },
])("shows the saved conversation and tool details of a linked $kind run", async ({ kind, storageOwnerId, role }) => {
  const own = kind === "private";
  const feed = { items: [{ ...answer, toolCallCount: 1 }], hasBefore: false, hasAfter: false, live: null, run: { name: "x", surface: "job", startedAt: 0 } };
  const detail = { ...answer, toolCalls: [linkedCall], reasoning: [] };
  mocks.window.mockResolvedValue(feed);
  mocks.teamWindow.mockResolvedValue(feed);
  mocks.detail.mockResolvedValue(detail);
  mocks.teamDetail.mockResolvedValue(detail);
  showLinked({ storageOwnerId }, role);
  fireEvent.click(await waitFor(() => activityDisclosure(root, /Worked.*1 (?:tool call|step)/)));
  fireEvent.click(activityDisclosure(root, "Reading the ledger"));
  expect(getByText(root, "Ledger total 42", { selector: "pre" })).toBeTruthy();
  expect(getByText(root, "Run answer")).toBeTruthy();
  expect((own ? mocks.window : mocks.teamWindow).mock.calls[0]![0]).toBe("pif@studio");
  expect((own ? mocks.detail : mocks.teamDetail).mock.calls[0]!.slice(0, 2)).toEqual(["pif@studio", linkedKey]);
  expect(own ? mocks.teamWindow : mocks.window).not.toHaveBeenCalled();
});

it("updates a running linked run and stops polling when it is done", async () => {
  vi.useFakeTimers();
  const active = (activity: string) => ({ ...windowFor(undefined, "job"), items: [input], live: { text: "", reasoning: [], toolCalls: [], activity } });
  mocks.window.mockResolvedValueOnce(active("Reading the bank statement"))
    .mockResolvedValueOnce(active("Reconciling the ledger"))
    .mockResolvedValue(windowFor("done", "job"));
  mocks.detail.mockResolvedValue({ ...answer, reasoning: [], toolCalls: [] });
  showLinked(running({ storageOwnerId: "alice" }));
  mocks.trace.mockReset()
    .mockResolvedValueOnce(trace(running({ sessionId: linkedKey, storageOwnerId: "alice" }), []))
    .mockResolvedValueOnce(trace(running({ sessionId: linkedKey, storageOwnerId: "alice" }), []))
    .mockResolvedValue(trace({ sessionId: linkedKey, storageOwnerId: "alice" }, []));
  await vi.advanceTimersByTimeAsync(0);
  expect(getByText(root, /Reading the bank statement/)).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, /Reconciling the ledger/)).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(getByText(root, "Done")).toBeTruthy();
  expect(getByText(root, "Run answer")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(mocks.window).toHaveBeenCalledTimes(3);
  expect(mocks.window.mock.calls.every(([agent]) => agent === "pif@studio")).toBe(true);
});

it("says that it could not load a linked run when the gateway is offline, and retries", async () => {
  mocks.window.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 502 })).mockResolvedValue(windowFor("done", "job"));
  showLinked({ storageOwnerId: "alice" });
  await waitFor(() => getByRole(root, "heading", { name: "Couldn’t load this run" }));
  fireEvent.click(getByRole(root, "button", { name: "Try again" }));
  await waitFor(() => expect(getByText(root, "Run answer")).toBeTruthy());
});

it("shows the unavailable state when the linked gateway refuses the conversation", async () => {
  mocks.window.mockRejectedValue(Object.assign(new Error("refused"), { status: 403 }));
  showLinked({ storageOwnerId: "alice" });
  await waitFor(() => getByRole(root, "heading", { name: "This run isn’t available" }));
  expect(queryByText(root, "No conversation was saved for this run.")).toBeNull();
});

it.each([
  { kind: "Team", storageOwnerId: null, role: "user", line: "Only admins can read the conversation of a Team job." },
  { kind: "private", storageOwnerId: "bob", role: "superadmin", line: "Only the owner of this job can read its conversation." },
])("tells who can read a linked $kind run, without a conversation request", async ({ storageOwnerId, role, line }) => {
  showLinked({ storageOwnerId }, role);
  await waitFor(() => getByText(root, line));
  expect(queryByText(root, "No conversation was saved for this run.")).toBeNull();
  expect(getByText(root, "Prompt")).toBeTruthy();
  await settle();
  expect(mocks.window).not.toHaveBeenCalled();
  expect(mocks.teamWindow).not.toHaveBeenCalled();
});

it("says that no conversation was saved for a linked run without a conversation key or messages", async () => {
  showLinked({ sessionId: undefined, storageOwnerId: null }, "user");
  await waitFor(() => getByText(root, "No conversation was saved for this run."));
  expect(mocks.teamWindow).not.toHaveBeenCalled();
});

const asked = (conversation: string) => ({ items: [{
  id: "jesse1", conversationId: "c3", parentRunId: null, agentId: "jesse", name: "Jesse", callerAgentId: "agent/a", callerName: "Pif", toolCallId: "call-1",
  origin: { kind: "chat", agentId: "agent/a", conversation, request: "Brief me", title: "Morning brief" },
  task: "Check the portfolio", status: "done", handedOff: true, waits: [], startedAt: 0, endedAt: 1000, hop: 1,
}] });

describe("Run pages of a job or webhook that asked other agents", () => {
  const key = "job:job/b:1759651200000";
  const openLink = () => queryByRole(root, "link", { name: "Open conversation" });

  it("links the job run to its conversation", async () => {
    mocks.trace.mockResolvedValue(trace({ sessionId: key }, []));
    mocks.agentRuns.mockResolvedValue(asked(key));
    show(JOB_URL);
    await waitFor(() => expect(openLink()?.getAttribute("href")).toBe("/agent-conversations/c3"));
    expect(mocks.agentRuns.mock.calls[0]!.slice(0, 2)).toEqual(["agent/a", key]);
  });

  it("shows no link for a run that asked nobody", async () => {
    mocks.trace.mockResolvedValue(trace({ sessionId: key }, []));
    show(JOB_URL);
    await waitFor(() => expect(mocks.agentRuns).toHaveBeenCalled());
    await settle();
    expect(openLink()).toBeNull();
  });

  it("links a webhook run to its conversation, with the Asked rows of the chat", async () => {
    const run = "webhook:bank:1";
    mocks.window.mockResolvedValue({
      items: [{ id: "a1", role: "assistant", text: "Asking Jesse.", timestamp: 2, toolCallCount: 1, hasTrace: true }],
      hasBefore: false, hasAfter: false, live: null, run: { name: "bank", surface: "webhook", startedAt: 0, status: "done" },
    });
    mocks.agentRuns.mockResolvedValue(asked(run));
    mocks.detail.mockResolvedValue({ id: "a1", timestamp: 2, text: "Asking Jesse.", reasoning: [],
      toolCalls: [{ id: "call-1", name: "ask_agent", status: "done", isError: false, arguments: { mode: "async" } }] });
    const history = show(`/chat/agent%2Fa?run=${encodeURIComponent(run)}`);
    await waitFor(() => expect(openLink()).not.toBeNull());
    await waitFor(() => expect(page().textContent).toContain("Asked Jesse · Check the portfolio"));
    fireEvent.click(getByRole(root, "button", { name: /Asked Jesse/ }));
    await waitFor(() => expect(history.get()).toBe("/agent-conversations/c3?run=jesse1"));
  });
});

describe("Stop on the job run page", () => {
  const stopButton = () => queryByRole(root, "button", { name: "Stop" }) as HTMLButtonElement | null;
  const bankSync = (state: object) => mocks.schedules.mockResolvedValue([{ id: "job/b", name: "Bank sync", enabled: true,
    schedule: { cron: "0 7 * * *", tz: "UTC" }, payload: { message: "Send digest" }, createdAt: 0, state }]);
  beforeEach(() => {
    mocks.stopRun.mockResolvedValue(undefined);
    bankSync({ runningForMs: 1_000, stoppable: true });
  });

  it("stops the running job, and says so while it waits", async () => {
    mocks.trace.mockResolvedValue(trace(running()));
    let finish!: () => void;
    mocks.stopRun.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    show(JOB_URL);
    await waitFor(() => expect(stopButton()).not.toBeNull());
    mocks.trace.mockResolvedValue(trace({ status: "error", error: "Stopped by Thinh" }));
    fireEvent.click(stopButton()!);
    await waitFor(() => expect((getByRole(root, "button", { name: "Stopping…" }) as HTMLButtonElement).disabled).toBe(true));
    expect(mocks.stopRun.mock.calls[0]!.slice(0, 2)).toEqual(["agent/a", "job/b"]);
    finish();
    await waitFor(() => expect(page().textContent).toContain("Stopped by Thinh"));
    expect(queryByRole(root, "button", { name: /Stop/ })).toBeNull();
  });

  it("says when the run cannot stop", async () => {
    mocks.trace.mockResolvedValue(trace(running()));
    mocks.stopRun.mockRejectedValue(new Error("boom"));
    show(JOB_URL);
    await waitFor(() => expect(stopButton()).not.toBeNull());
    fireEvent.click(stopButton()!);
    await waitFor(() => getByText(root, "Couldn’t stop this run. Try again."));
    expect(stopButton()!.disabled).toBe(false);
  });

  it("has no Stop while the check script runs", async () => {
    bankSync({ runningForMs: 1_000 });
    mocks.trace.mockResolvedValue(trace(running({ runKind: "script_only" }), []));
    show(JOB_URL);
    await waitFor(() => expect(heading().textContent).toBe("Bank sync"));
    await settle();
    expect(stopButton()).toBeNull();
  });
});

describe("The page of a team webhook run", () => {
  it("opens for a viewer who can read the team run, with name, start and status", async () => {
    mocks.window.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    mocks.teamWindow.mockResolvedValue({
      items: [], hasBefore: false, hasAfter: false, live: null,
      run: { name: "deploy-failed", surface: "webhook", startedAt: Date.parse("2026-12-18T10:15:00Z"), status: "done" },
    });
    show(`/chat/agent%2Fa?run=${encodeURIComponent("webhook:deploy-failed:1")}`);
    await waitFor(() => expect(heading().textContent).toBe("deploy-failed"));
    expect(page().textContent).toMatch(/Done.*18/);
  });
});

describe("The link of a conversation to its job run", () => {
  it("opens a team job run that the viewer can read", async () => {
    mocks.runs.mockResolvedValue([]);
    mocks.window.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    mocks.teamWindow.mockResolvedValue({
      items: [], hasBefore: false, hasAfter: false, live: null,
      run: { name: "Orchard inventory", surface: "job", startedAt: Date.parse("2026-12-18T10:15:00Z"), status: "done" },
    });
    show(`/chat/agent%2Fa?run=${encodeURIComponent("job:orchard:1790000000000")}`);
    await waitFor(() => expect(heading().textContent).toBe("Orchard inventory"));
  });
});
