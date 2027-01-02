import { activityDisclosure, activityDisclosures } from "./activity-test-utils";
import type { ComponentProps } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, getAllByRole, getAllByText, getByRole, getByText, queryAllByRole, queryByRole, queryByText, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import type { FeedDetail, FeedItem, FeedLive, FeedPart, FeedToolCall } from "@mage/shared/types";
import type { HistoryViewMode } from "../../api/types";
import { createFeedDetails, FeedTranscript, feedAppViewCalls } from "./FeedTranscript";
import { UserImageThumbnails } from "./UserImageThumbnails";
import { createFeedWindow } from "./feed-window";
import { createAppViews, viewKey } from "./appViews";
import { createChatSubagents } from "./chat-subagents";
import { fetchChatSubagents } from "../../api/subagents";
import { clearCached } from "../../api/cache";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";

vi.mock("../../api/subagents", () => ({ fetchChatSubagents: vi.fn(async () => ({ items: [] })) }));

const started = Date.UTC(2026, 9, 1, 10, 0);
const later = Date.UTC(2026, 9, 1, 10, 3);
const finished = Date.UTC(2026, 9, 1, 10, 5);
const view = {
  server: "yoplai", tool: "send_file", resourceUri: "ui://yoplai/file-viewer", recordId: "orchard-file",
  file: { fileId: "orchard-map", filename: "orchard.png", mimeType: "image/png", size: 125 },
};
const scan: FeedToolCall = { id: "scan", name: "scan_orchard", status: "done", isError: false };
const file: FeedToolCall = { id: "map", name: "send_file", status: "done", isError: false, result: { text: "File sent", view } };
let root: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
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
  vi.unstubAllGlobals();
});

function mount(load: (id: string, signal: AbortSignal) => Promise<FeedDetail>, mode: HistoryViewMode, room = false,
  extra: Partial<ComponentProps<typeof FeedTranscript>> = {}, withSubagents = false) {
  let feed!: ReturnType<typeof createFeedWindow>;
  let appViews!: ReturnType<typeof createAppViews>;
  dispose = render(() => {
    feed = createFeedWindow(async () => ({ items: [], hasBefore: false, hasAfter: false, live: null }));
    const details = createFeedDetails(load, () => {});
    appViews = createAppViews(() => "orchard", () => feedAppViewCalls(feed, details));
    const subagents = withSubagents ? createChatSubagents("orchard", "main", () => {}) : undefined;
    return <FeedTranscript subagents={subagents} feed={feed} details={details} agentId="orchard" mode={mode} appViews={appViews}
      sessionId="orchard" sending={false} onUserMessage={async () => {}} showAssistantSender={room} {...extra} />;
  }, root);
  let seq = 0;
  return {
    frame(items: FeedItem[], live: FeedLive | null = null) {
      feed.onFrame({ type: "feed_snapshot", seq: ++seq, agentId: "orchard", hasBefore: false, items, live });
    },
    openMap: () => appViews.open(viewKey(view)),
    addPendingSend: feed.addPendingSend,
    flashMessage: feed.flashMessage,
  };
}

function expectOrder(...elements: Element[]) {
  for (let index = 1; index < elements.length; index++) {
    expect(elements[index - 1].compareDocumentPosition(elements[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

it("keeps a subagent call in the activity group and shows its progress below it", async () => {
  const call: FeedToolCall = { id: "survey", name: "subagent", status: "running", isError: false,
    arguments: { action: "start", label: "Survey", prompt: "Check the orchard." } };
  vi.mocked(fetchChatSubagents).mockResolvedValueOnce({ items: [] });
  const chat = mount(async () => { throw new Error("no stored detail"); }, "simple", false, {}, true);
  chat.frame([], {
    runId: "turn", text: "", reasoning: [], toolCalls: [call], parts: [{ type: "tool", call }],
  });
  const row = getByRole(root, "button", { name: /Subagent Survey working/ });
  expectOrder(activityDisclosure(root, "Subagent · start…"), row);
  fireEvent.click(row);
  expect(getByText(root, "Check the orchard.")).toBeTruthy();
  expect(getByText(root, "Started")).toBeTruthy();
  expect(queryByRole(root, "button", { name: "Stop subagent" })).toBeNull();
});

it.each([
  ["done", "finished in", "First harvest.", "Finished"],
  ["error", "failed after", "The fixture failed.", "Failed"],
  ["interrupted", "stopped after", undefined, "Stopped"],
] as const)("shows %s outcomes on a completed sync dispatch", async (status, verb, gist, lastStep) => {
  const call: FeedToolCall = { id: "survey", name: "subagent", status: "done", isError: status === "error",
    arguments: { action: "start", label: "Survey", prompt: "Check the orchard." } };
  const detail: FeedDetail = { id: "m_answer", timestamp: finished, text: "Survey closed.", reasoning: [],
    toolCalls: [call], parts: [{ type: "tool", call }] };
  vi.mocked(fetchChatSubagents).mockResolvedValueOnce({ items: [{
    id: "survey-run", toolCallId: call.id, label: "Survey", cwd: "/tmp", prompt: "Initial prompt.",
    status, mode: "sync", profile: "Researcher", cli: "codex", model: "fixture-model",
    startedAt: "2026-10-01T10:00:00.000Z", finishedAt: "2026-10-01T10:00:42.000Z",
    output: "**First harvest.** There were three trees.\n\nThe second paragraph.",
    lastError: status === "error" ? "The fixture failed." : undefined,
    updates: [
      { at: "2026-10-01T10:00:11.000Z", text: "Reading prices.md", kind: "tool" },
      { at: "2026-10-01T10:00:12.000Z", text: "Reading it again", kind: "text" },
    ],
  }] });
  const { frame } = mount(async () => detail, "simple", false, { agentName: "Orchard" }, true);
  frame([{ ...detail, role: "assistant", toolCallCount: 1 }]);
  const row = await waitFor(() => getByRole(root, "button", { name: new RegExp(`Survey ${verb} 0m 42s`) }));
  if (gist) expect(row.textContent).toContain(gist);
  fireEvent.click(row);
  expect(getByText(root, "Researcher · Codex · fixture-model · Orchard waited for the result")).toBeTruthy();
  expect(within(getByRole(root, "list")).getByText(lastStep)).toBeTruthy();
  expect(getByText(root, "Read prices.md")).toBeTruthy();
  expect(getByText(root, "Reading it again")).toBeTruthy();
  expect(queryByText(root, "The second paragraph.")).toBeNull();
  expect(!!queryByText(root, "First harvest. There were three trees.")).toBe(status === "done");
  expect(queryByRole(root, "button", { name: "Stop subagent" })).toBeNull();
});

it.each([[true, "run"], [false, undefined]])("marks the last answer as running without a live frame when asked: %s", async (runningTail, state) => {
  const call: FeedToolCall = { id: "scan", name: "scan_orchard", status: "running", isError: false, label: "Scanning the north rows" };
  const detail: FeedDetail = { id: "m_2", timestamp: started, text: "", reasoning: [], toolCalls: [call],
    parts: [{ type: "tool", call }] };
  const { frame } = mount(async () => detail, "full", false, { runningTail });
  frame([{ id: "m_1", role: "user", sender: "Local user", timestamp: started, text: "Survey the orchard" },
    { id: "m_2", role: "assistant", timestamp: started, text: "", toolCallCount: 1 }]);
  await waitFor(() => expect(root.querySelector(".yp-activity")).not.toBeNull());
  expect(root.querySelector(".yp-activity")?.getAttribute("data-state") ?? undefined).toBe(state);
  if (runningTail) expect(root.querySelector(".yp-activity")!.textContent).toContain("Scanning the north rows");
});

it("keeps a plain activity group when the extension is disabled", async () => {
  const call: FeedToolCall = { id: "survey", name: "subagent", status: "running", isError: false,
    arguments: { action: "start", label: "Survey" } };
  vi.mocked(fetchChatSubagents).mockResolvedValueOnce(null);
  const { frame } = mount(async () => { throw new Error("no stored detail"); }, "simple", false, {}, true);
  frame([], { runId: "turn", text: "", reasoning: [], toolCalls: [call], parts: [{ type: "tool", call }] });
  await waitFor(() => expect(queryByRole(root, "button", { name: /Subagent Survey working/ })).toBeNull());
  expect(activityDisclosure(root, "Subagent · start…")).toBeTruthy();
});

it.each(["simple", "full"] as const)("shows the stored trace, messages and file in order in %s view", async (mode) => {
  const detail: FeedDetail = {
    id: "m_2", timestamp: started, text: "I’ll look around.\nHere is the orchard map.\nThe orchard is ready.",
    reasoning: ["Where to start?"], toolCalls: [scan, file], parts: [
      { type: "thinking", thinking: "Where to start?" },
      { type: "text", text: "I’ll look around.", timestamp: started },
      { type: "tool", call: scan },
      { type: "text", text: "Here is the orchard map.", timestamp: later },
      { type: "tool", call: file },
      { type: "text", text: "The orchard is ready.", timestamp: finished },
    ],
  };
  const { frame, openMap } = mount(async () => detail, mode);
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: detail.text, toolCallCount: 2 }]);
  await waitFor(() => activityDisclosure(root, /Worked · 1 (step|tool call)/));
  openMap();
  const first = getByText(root, "I’ll look around.");
  const second = getByText(root, "Here is the orchard map.");
  const last = getByText(root, "The orchard is ready.");
  expectOrder(activityDisclosure(root, "Worked"), first,
    activityDisclosure(root, mode === "simple" ? "Worked · 1 step" : "Worked · 1 tool call"), second,
    getByRole(root, "button", { name: /orchard\.png/ }), last);
  expect(queryByRole(root, "button", { name: "Thought" })).toBeNull();
  expect(Array.from(root.querySelectorAll("time"), (time) => time.dateTime)).toEqual([
    "2026-10-01T10:00:00.000Z", "2026-10-01T10:03:00.000Z", "2026-10-01T10:05:00.000Z",
  ]);
  expectOrder(last, getByRole(root, "button", { name: "Copy reply" }));
});

it("puts delivery, stop, time and actions beneath the final reply", () => {
  const branch = vi.fn();
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple", false, { onStartThread: branch });
  frame([{ id: "m_2", role: "assistant", sender: "Orchard", timestamp: started, text: "Forty pears.", toolCallCount: 0,
    stopped: true, deliveries: [{ surface: "slack", state: "sent" }] }]);
  const time = getByRole(root, "time");
  const thread = getByRole(root, "button", { name: "Start a thread from here" });
  const delivery = getByText(root, "Slack · sent");
  expect(delivery.querySelector('img[alt=""]')?.getAttribute("src")).toMatch(/slack\.svg/);
  expectOrder(getByText(root, "Forty pears."), getByText(root, "Stopped"), delivery, time,
    getByRole(root, "button", { name: "Copy reply" }), thread);
  expect(time.title).toMatch(/^Orchard · Thursday, October 1, 2026/);
  fireEvent.click(thread);
  expect(branch).toHaveBeenCalledWith("m_2");
});

it("shows only the silent notice for a settled NO_REPLY without a delivery", () => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple", false, { agentName: "Orchard" });
  frame([{ id: "m_2", role: "assistant", sender: "Orchard", timestamp: started, text: "NO_REPLY", toolCallCount: 0 }]);
  expect(getByText(root, /chose not to reply anything/).textContent).toContain("Orchard chose not to reply anything.");
  expect(queryByText(root, "NO_REPLY")).toBeNull();
  expect(queryByText(root, / · (pending|sent|uncertain)$/)).toBeNull();
  expect(queryByRole(root, "button", { name: "Copy reply" })).toBeNull();
});

it("labels only the stopped reply", () => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple");
  frame([
    { id: "m_1", role: "assistant", timestamp: started, text: "The lantern is lit.", toolCallCount: 0, stopped: true },
    { id: "m_2", role: "assistant", timestamp: later, text: "The path is clear.", toolCallCount: 0 },
  ]);
  expectOrder(getByText(root, "The lantern is lit."), getByText(root, "Stopped"), getByText(root, "The path is clear."));

  frame([{ id: "m_1", role: "assistant", timestamp: started, text: "NO_REPLY", toolCallCount: 0, stopped: true }]);
  expectOrder(getByText(root, "NO_REPLY"), getByText(root, "Stopped"));
});

it("puts Reply between Copy and the thread action, with View run last", async () => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple", true, {
    onStartThread: () => {}, threadLabel: "Reply in thread",
    assistantReplyAction: () => <button type="button">Reply to Pilot</button>,
    assistantActions: (item) => <button type="button" aria-label="View run">{item.id}</button>,
  });
  frame([{ id: "m_2", role: "assistant", sender: "Pilot", timestamp: started, text: "Forty pears.", toolCallCount: 0 }]);
  const run = await waitFor(() => getByRole(root, "button", { name: "View run" }));
  expect(run.closest(".feed-reply-actions")).toBe(getByRole(root, "button", { name: "Copy reply" }).closest(".feed-reply-actions"));
  const reply = getByRole(root, "button", { name: "Reply to Pilot" });
  const thread = getByRole(root, "button", { name: "Reply in thread" });
  expect(thread.getAttribute("data-tip")).toBe("Reply in thread");
  expect(thread.hasAttribute("title")).toBe(false);
  expectOrder(getByRole(root, "button", { name: "Copy reply" }), reply, thread, run);
});

it("opens one message's actions at a time on tap, closes them on a second tap, and ignores taps on buttons", async () => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple");
  frame([
    { id: "m_1", role: "assistant", timestamp: started, text: "Forty pears.", toolCallCount: 0 },
    { id: "m_2", role: "assistant", timestamp: later, text: "Nine plums.", toolCallCount: 0 },
  ]);
  await waitFor(() => getByText(root, "Nine plums."));
  const first = root.querySelector<HTMLElement>('[data-feed-message="m_1"]')!;
  const second = root.querySelector<HTMLElement>('[data-feed-message="m_2"]')!;
  const open = () => [...root.querySelectorAll("[data-feed-message]")].filter((row) => row.classList.contains("feed-row-actions-open"));
  expect(open()).toEqual([]);
  fireEvent.click(getByText(first, "Forty pears."));
  expect(open()).toEqual([first]);
  fireEvent.click(getByText(second, "Nine plums."));
  expect(open()).toEqual([second]);
  fireEvent.click(getByRole(second, "button", { name: "Copy reply" }));
  expect(open()).toEqual([second]);
  fireEvent.click(getByText(second, "Nine plums."));
  expect(open()).toEqual([]);
});

it("holds unordered live calls while detail loads and reconciles each call in stored order", async () => {
  const pending: ((detail: FeedDetail) => void)[] = [];
  const { frame, openMap } = mount(() => new Promise<FeedDetail>((resolve) => pending.push(resolve)), "full");
  const item = (text: string, toolCallCount: number): FeedItem => ({ id: "m_2", role: "assistant", timestamp: started, text, toolCallCount });
  const live = (toolCalls: FeedToolCall[], text = "", reasoning: string[] = []): FeedLive => ({ runId: "orchard", toolCalls, text, reasoning });
  const parent: FeedToolCall = { id: "parent", name: "plan_route", status: "running", isError: false };
  const sibling: FeedToolCall = { id: "sibling", name: "check_weather", status: "running", isError: false };
  const nested = { ...file, parentToolCallId: "parent" };
  const firstText = { type: "text" as const, text: "I’ll look around.", timestamp: started };
  const secondText = { type: "text" as const, text: "Here is the orchard map.", timestamp: later };
  const runningScan = { ...scan, status: "running" as const };
  const doneScan = { ...scan, result: { text: "The gate is clear." } };
  const firstDetail: FeedDetail = {
    id: "m_2", timestamp: started, text: firstText.text, reasoning: [], toolCalls: [runningScan],
    parts: [firstText, { type: "tool", call: runningScan }],
  };
  frame([item(firstText.text, 1)], live([doneScan]));
  await waitFor(() => expect(pending).toHaveLength(1));
  expect(getByText(root, firstText.text)).toBeTruthy();
  expect(activityDisclosures(root, /tool call|Check weather…/)[0] ?? null).toBeNull();
  pending.shift()!(firstDetail);
  const scanning = await waitFor(() => activityDisclosure(root, "Thinking…"));
  expectOrder(getByText(root, firstText.text), scanning);
  expect(activityDisclosures(root, /^Thinking…$|^Worked/)).toHaveLength(1);
  activityDisclosure(root, "Thinking…").click();
  activityDisclosure(root, "scan_orchard").click();
  expect(getByText(root, "The gate is clear.", { selector: "pre" }).closest("details")?.open).toBe(true);

  const text = "I’ll look around.\nHere is the orchard map.";
  frame([item(text, 4)], live([parent, sibling, nested], secondText.text));
  await waitFor(() => expect(pending).toHaveLength(1));
  const second = getByText(root, secondText.text);
  expectOrder(getByText(root, firstText.text), scanning, second);
  expect(queryByRole(root, "button", { name: /orchard\.png/ })).toBeNull();
  expect(activityDisclosures(root, /Worked · 1 tool call/)).toEqual([scanning]);

  const saved = [doneScan, parent, nested, sibling];
  pending.shift()!({ ...firstDetail, text, toolCalls: saved, parts: [
    firstText, { type: "tool", call: doneScan }, secondText,
    { type: "tool", call: parent }, { type: "tool", call: nested }, { type: "tool", call: sibling },
  ] });
  await waitFor(() => expect(activityDisclosures(root, /tool call|Check weather…/)).toHaveLength(3));
  openMap();
  const groups = activityDisclosures(root, /tool call|Check weather…/);
  const card = getByRole(root, "button", { name: /orchard\.png/ });
  expectOrder(getByText(root, firstText.text), groups[0], getByText(root, secondText.text), groups[1], card, groups[2]);
  expect(queryByText(root, "I’ll look around. Here is the orchard map.")).toBeNull();

  frame([item(text, 4)], live([], "Ready to hand this over.", ["Review the map."]));
  groups[2].click();
  expectOrder(card, activityDisclosure(root, "Review the map"), getByText(root, "Ready to hand this over."));
});

it("places a live-only nested file after its stored parent and before the next top-level call", async () => {
  const parent: FeedToolCall = { id: "parent", name: "plan_route", status: "running", isError: false };
  const sibling: FeedToolCall = { id: "sibling", name: "check_weather", status: "running", isError: false };
  const detail: FeedDetail = {
    id: "m_2", timestamp: started, text: "Here is the orchard map.", reasoning: [], toolCalls: [parent, sibling],
    parts: [{ type: "text", text: "Here is the orchard map.", timestamp: started }, { type: "tool", call: parent }, { type: "tool", call: sibling }],
  };
  const { frame, openMap } = mount(async () => detail, "full");
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: detail.text, toolCallCount: 2 }], {
    text: "", reasoning: [], toolCalls: [parent, sibling, { ...file, parentToolCallId: parent.id }],
  });
  await waitFor(() => activityDisclosure(root, "Check weather…"));
  openMap();
  const card = getByRole(root, "button", { name: /orchard\.png/ });
  activityDisclosure(root, "Worked · 2 tool calls").click();
  activityDisclosure(root, "Check weather…").click();
  expectOrder(getByText(root, "Here is the orchard map."), getByText(root, "plan_route"),
    getByText(root, "send_file"), card, getByText(root, "check_weather"));
});

it("shows how long a settled Durable tool call worked", async () => {
  const call = { ...scan, startedAt: started, endedAt: started + 12_000, result: { text: "Orchard scanned." } };
  const detail: FeedDetail = {
    id: "m_2", text: "The orchard is ready.", timestamp: finished, reasoning: [], toolCalls: [call],
    parts: [{ type: "tool", call }],
  };
  const { frame } = mount(async () => detail, "simple");
  frame([{ id: "m_2", role: "assistant", timestamp: finished, text: detail.text, toolCallCount: 1 }]);
  await waitFor(() => activityDisclosure(root, "Worked for 12s · 1 step"));
});

it("uses the existing flat display for a Room answer with an empty parts list", async () => {
  const detail: FeedDetail = {
    id: "m_2", text: "The orchard is ready.", timestamp: started, reasoning: [], toolCalls: [scan], parts: [],
  };
  const { frame } = mount(async () => detail, "simple", true);
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: detail.text, sender: "Surveyor", toolCallCount: 1 }]);
  const trace = await waitFor(() => activityDisclosure(root, "Worked · 1 step"));
  expectOrder(getByText(root, "Surveyor"), trace, getByText(root, "The orchard is ready."));
  expect(root.querySelector("time")?.dateTime).toBe("2026-10-01T10:00:00.000Z");
});

it("continues a live answer and its checklist below a memory refresh", async () => {
  const plan: FeedLive["plan"] = { steps: [{ id: "finish", text: "Finish the orchard survey", status: "in_progress" }] };
  const previous: FeedItem = { id: "m_2", role: "assistant", timestamp: started, text: "The first row is clear.", toolCallCount: 0, plan };
  const seam: FeedItem = {
    id: "m_3", role: "seam", timestamp: later, text: "Context compacted", reason: "threshold", carried: { firstKept: "m_2", indexed: 0 },
  };
  const { frame } = mount(async () => { throw new Error("This answer has no visible tools"); }, "simple");
  frame([previous, seam], { text: "I’ll check the second row.", reasoning: [], toolCalls: [], plan });
  const divider = getByRole(root, "button", { name: /Memory refreshed/ });
  const next = getByText(root, "I’ll check the second row.");
  expectOrder(getByText(root, "The first row is clear."), divider, next, getByText(root, "Finish the orchard survey"));

  frame([{ ...previous, plan: undefined }, seam, {
    id: "m_4", role: "assistant", timestamp: finished, text: "The second row is clear.", toolCallCount: 0, plan,
  }]);
  expectOrder(getByText(root, "The first row is clear."), divider, getByText(root, "The second row is clear."), getByText(root, "Finish the orchard survey"));
});

it("keeps a visible live result while the next detail request is pending", async () => {
  const call = { ...scan, status: "running" as const };
  const detail: FeedDetail = {
    id: "m_2", timestamp: started, text: "I’ll look around.", reasoning: [], toolCalls: [call],
    parts: [{ type: "text", text: "I’ll look around.", timestamp: started }, { type: "tool", call }],
  };
  const pending: ((detail: FeedDetail) => void)[] = [];
  const { frame } = mount(() => new Promise<FeedDetail>((resolve) => pending.push(resolve)), "full");
  const saved: FeedItem = { id: "m_2", role: "assistant", timestamp: started, text: detail.text, toolCallCount: 1 };
  frame([saved], { text: "", reasoning: [], toolCalls: [{ ...scan, result: { text: "The gate is clear." } }] });
  await waitFor(() => expect(pending).toHaveLength(1));
  pending.shift()!(detail);
  (await waitFor(() => activityDisclosure(root, "Thinking…"))).click();
  activityDisclosure(root, "scan_orchard").click();
  expect(getByText(root, "The gate is clear.", { selector: "pre" }).closest("details")?.open).toBe(true);

  frame([saved], { text: "", reasoning: [], toolCalls: [] });
  await waitFor(() => expect(pending).toHaveLength(1));
  expect(getByText(root, "The gate is clear.", { selector: "pre" }).closest("details")?.open).toBe(true);
  expect(activityDisclosures(root, "scan_orchard")).toHaveLength(1);
});

it("does not append an older live partial after detail already contains newer messages", async () => {
  const detail: FeedDetail = {
    id: "m_2", timestamp: started, text: "I’ll look around.\nThe gate is clear.\nThe orchard is ready.",
    reasoning: [], toolCalls: [scan], parts: [
      { type: "text", text: "I’ll look around.", timestamp: started }, { type: "tool", call: scan },
      { type: "text", text: "The gate is clear.", timestamp: later },
      { type: "text", text: "The orchard is ready.", timestamp: finished },
    ],
  };
  const { frame } = mount(async () => detail, "simple");
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: "I’ll look around.", toolCallCount: 1 }],
    { text: "The gate is clear.", reasoning: [], toolCalls: [] });
  const last = await waitFor(() => getByText(root, "The orchard is ready."));
  expectOrder(getByText(root, "I’ll look around."), getByText(root, "The gate is clear."), last);
});

const img = (filename: string, fileId?: string) => ({ filename, mimeType: "image/png", ...(fileId && { fileId }) });
const sent = (text: string, attachments: { filename: string; mimeType: string; fileId?: string }[]): FeedItem =>
  ({ id: "m_1", role: "user", sender: "Local user", timestamp: started, text, attachments });
const noLoad = async () => { throw new Error("no detail"); };

it("formats settled and pending user messages, keeping typed HTML and media as text", async () => {
  const markdown = [
    "> Check the orchard",
    "",
    "Use `pear`, *ripe*, and **fresh**.\nNext line.",
    "",
    "```text\ncollect pears\n```",
    "",
    "- Basket",
    "",
    "| Fruit | Count |\n| --- | --- |\n| Pear | 3 |",
    "",
    '<script>"orchard"</script>',
    "",
    '[<img>](https://example.invalid "A \\"small\\" orchard")',
    "![Tile](https://example.invalid/tile.png) [Map](/api/media/download/map.pdf)",
  ].join("\n");
  const { frame, addPendingSend } = mount(noLoad, "simple");
  frame([sent(markdown, []), { ...sent("ok", []), id: "m_2", timestamp: later }]);
  addPendingSend(markdown);

  const bubbles = await waitFor(() => {
    const rows = [...root.querySelectorAll<HTMLElement>(".message.user")];
    expect(rows).toHaveLength(3);
    return rows;
  });
  expect([...bubbles[1].querySelectorAll(".content > *")].map((element) => [element.tagName, element.textContent]))
    .toEqual([["P", "ok"]]);
  for (const bubble of [bubbles[0], bubbles[2]]) {
    expect(bubble.querySelector("blockquote p")?.textContent).toBe("Check the orchard");
    expect(bubble.querySelector("p code")?.textContent).toBe("pear");
    expect(bubble.querySelector("em")?.textContent).toBe("ripe");
    expect(bubble.querySelector("strong")?.textContent).toBe("fresh");
    expect(bubble.querySelector("p code")?.parentElement?.querySelector("br")).toBeTruthy();
    expect(bubble.querySelector("pre code")?.textContent).toBe("collect pears\n");
    expect(getByRole(bubble, "button", { name: "Copy code" })).toBeTruthy();
    expect(bubble.querySelector("ul li")?.textContent).toBe("Basket");
    expect(bubble.querySelector("tbody td")?.textContent).toBe("Pear");
    const link = getByRole(bubble, "link", { name: "<img>" });
    expect(link.getAttribute("title")).toBe('A "small" orchard');
    expect(bubble.querySelectorAll("a")).toHaveLength(1);
    expect(bubble.querySelector("script, img")).toBeNull();
    expect(bubble.textContent).toContain('<script>"orchard"</script>');
    expect(bubble.textContent).toContain("Tile Map");
  }
});

it("copies a formatted user message with the existing rich and plain clipboard formats", async () => {
  const write = vi.fn<(items: ClipboardItem[]) => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal("ClipboardItem", class {
    constructor(public data: Record<string, Blob>) {}
  });
  vi.stubGlobal("navigator", { ...navigator, clipboard: { write } });
  mount(noLoad, "simple", false, { showUserActions: true })
    .frame([sent("> **Orchard**\n\n[Map](/api/media/download/map.pdf)", [])]);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Copy message" })));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  const item = write.mock.calls[0][0][0] as unknown as { data: Record<string, Blob> };
  const read = (type: string) => new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(item.data[type]);
  });
  expect(await read("text/plain")).toBe("Orchard\n\nMap (/api/media/download/map.pdf)");
  expect(await read("text/html")).toContain("<p><a href=\"/api/media/download/map.pdf\">Map</a></p>");
  expect(await read("text/html")).toContain("<p><strong>Orchard</strong></p>");
});

it.each([
  ["a send with an empty message", "Attachments: tile.png"],
  ["the composer placeholder", "Attached file(s).\n\nAttachments: tile.png"],
])("shows an image-only send (%s) as a thumbnail without a bubble or file name", async (_name, text) => {
  mount(noLoad, "simple").frame([sent(text, [img("tile.png", "f1")])]);
  const button = await waitFor(() => getByRole(root, "button", { name: "Open tile.png" }));
  expect(button.querySelector("img")?.getAttribute("src")).toBe("/api/media/download/f1");
  const bubble = root.querySelector(".message.user")!;
  expect(bubble.classList.contains("image-only")).toBe(true);
  expect(bubble.querySelector(".content")).toBeNull();
  expect(getByRole(root, "time").title).toMatch(/^Local user · /);
  expect(root.textContent).not.toContain("tile.png");
  expect(root.textContent).not.toContain("Attached file(s).");
  expectOrder(button, bubble);
});

it("keeps typed text and lists non-image files under the thumbnails", async () => {
  mount(noLoad, "simple").frame([sent("Look at these\n\nAttachments: a.png, b.png, plan.pdf",
    [img("a.png", "f1"), img("b.png", "f2"), { filename: "plan.pdf", mimeType: "application/pdf", fileId: "f3" }])]);
  await waitFor(() => getByRole(root, "button", { name: "Open a.png" }));
  expect(queryAllByRole(root, "button", { name: /^Open / })).toHaveLength(2);
  expect(root.querySelector(".message.user")?.classList.contains("image-only")).toBe(false);
  expect([...root.querySelectorAll(".message.user .content p")].map((p) => p.textContent))
    .toEqual(["Look at these", "Attachments: plan.pdf"]);
});

it("drops only a thumbnail that fails to load and names that file in the text", async () => {
  mount(noLoad, "simple").frame([sent("Attachments: a.png, b.png", [img("a.png", "f1"), img("b.png", "f2")])]);
  const first = await waitFor(() => getByRole(root, "button", { name: "Open a.png" }));
  fireEvent.error(first.querySelector("img")!);
  await waitFor(() => expect(queryByRole(root, "button", { name: "Open a.png" })).toBeNull());
  expect(getByRole(root, "button", { name: "Open b.png" })).toBeTruthy();
  expect(root.querySelector(".message.user .content p")?.textContent).toBe("Attachments: a.png");
});

it("renders today's text when no attachment can be a thumbnail", async () => {
  mount(noLoad, "simple").frame([sent("Look\n\nAttachments: tile.png", [img("tile.png")])]);
  await waitFor(() => expect([...root.querySelectorAll(".message.user .content p")].map((p) => p.textContent))
    .toEqual(["Look", "Attachments: tile.png"]));
  expect(queryAllByRole(root, "button", { name: /^Open / })).toHaveLength(0);
});

it("opens the viewer on the clicked image with only this message's images", async () => {
  mount(noLoad, "simple").frame([sent("Attachments: a.png, b.png", [img("a.png", "f1"), img("b.png", "f2")])]);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Open b.png" })));
  const dialog = await waitFor(() => getByRole(document.body, "dialog"));
  expect(dialog.textContent).toContain("b.png");
  expect(dialog.textContent).toContain("2 / 2");
});

it("keeps the open viewer steady when a thumbnail fails to load afterwards", async () => {
  mount(noLoad, "simple").frame([sent("Attachments: a.png, b.png", [img("a.png", "f1"), img("b.png", "f2")])]);
  const second = await waitFor(() => getByRole(root, "button", { name: "Open b.png" }));
  fireEvent.click(second);
  const dialog = await waitFor(() => getByRole(document.body, "dialog"));
  fireEvent.error(root.querySelector("img[alt='a.png']")!);
  await waitFor(() => expect(queryByRole(root, "button", { name: "Open a.png" })).toBeNull());
  expect(dialog.textContent).toContain("b.png");
  expect(dialog.textContent).toContain("2 / 2");
});

const narrate = (text: string): FeedPart => ({ type: "text", text, timestamp: started });
const runCalls = (status: "running" | "done" = "done"): FeedToolCall[] => [
  { id: "read", name: "read_tray", status, isError: false },
  { id: "water", name: "water_tray", status, isError: false },
];
const runParts = (calls: FeedToolCall[]): FeedPart[] => [
  narrate("Reading the trays."), { type: "tool", call: calls[0] },
  narrate("Now watering."), { type: "thinking", thinking: "Which tray?" }, { type: "tool", call: calls[1] },
  narrate("All watered."),
];
const liveRun = (parts: FeedPart[], calls: FeedToolCall[]): FeedLive => ({
  runId: "orchard", toolCalls: calls, reasoning: ["Which tray?"],
  text: "Reading the trays.\nNow watering.\nAll watered.", parts,
});

it("shows live narration between the activity groups it happened around, with no stored answer yet", async () => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "full");
  const calls = runCalls();
  frame([], liveRun(runParts(calls), calls));
  const first = await waitFor(() => getByText(root, "Reading the trays."));
  const groups = activityDisclosures(root, /tool call|Check weather…/);
  expect(groups).toHaveLength(2);
  expectOrder(first, groups[0], getByText(root, "Now watering."), groups[1], getByText(root, "All watered."));
});

it("keeps the same narration order through live, settled-without-detail and settled-with-detail", async () => {
  const pending: ((detail: FeedDetail) => void)[] = [];
  const { frame } = mount(() => new Promise<FeedDetail>((resolve) => pending.push(resolve)), "full");
  const calls = runCalls();
  const parts = runParts(calls);
  const check = () => {
    expect(activityDisclosures(root, /tool call|Check weather…/)).toHaveLength(2);
    expect(root.textContent!.match(/Reading the trays\./g)).toHaveLength(1);
    expect(root.textContent!.match(/Now watering\./g)).toHaveLength(1);
    expect(root.textContent!.match(/All watered\./g)).toHaveLength(1);
    const groups = activityDisclosures(root, /tool call|Check weather…/);
    expectOrder(getByText(root, "Reading the trays."), groups[0], getByText(root, "Now watering."), groups[1], getByText(root, "All watered."));
  };
  const live = liveRun(parts, calls);
  frame([], live);
  await waitFor(check);
  const stored: FeedItem = { id: "m_2", role: "assistant", timestamp: started, text: "Reading the trays.\nNow watering.\nAll watered.", toolCallCount: 2 };
  frame([stored], null);
  await waitFor(() => expect(pending).toHaveLength(1));
  check();
  pending.shift()!({ id: "m_2", timestamp: started, text: stored.text, reasoning: ["Which tray?"], toolCalls: calls, parts });
  await waitFor(() => expect(root.querySelector(".feed-row")).toBeTruthy());
  await waitFor(check);
});

it("keeps narration visible and shows the silent notice for a NO_REPLY final part", async () => {
  const calls = runCalls().slice(0, 1);
  const parts: FeedPart[] = [narrate("Checking the tray."), { type: "tool", call: calls[0] }, narrate("NO_REPLY")];
  const text = "Checking the tray.\nNO_REPLY";
  const { frame } = mount(async () => ({ id: "m_2", timestamp: started, text, reasoning: [], toolCalls: calls, parts }), "full");
  frame([{ id: "m_2", role: "assistant", timestamp: started, text, toolCallCount: 1 }]);
  await waitFor(() => getByText(root, "Checking the tray."));
  expect(getByText(root, /chose not to reply anything/)).toBeTruthy();
  expect(queryByText(root, "NO_REPLY")).toBeNull();
});

it("keeps narration and the silent notice on reload while detail is still loading", async () => {
  const calls = runCalls().slice(0, 1);
  const pending: ((detail: FeedDetail) => void)[] = [];
  const parts: FeedPart[] = [narrate("Checking the tray."), { type: "tool", call: calls[0] }, narrate("NO_REPLY\n")];
  const text = "Checking the tray.\nNO_REPLY\n";
  const { frame } = mount(() => new Promise<FeedDetail>((resolve) => pending.push(resolve)), "full");
  frame([{ id: "m_2", role: "assistant", timestamp: started, text, reply: "NO_REPLY\n", toolCallCount: 1 }]);
  const check = () => {
    expect(getByText(root, "Checking the tray.")).toBeTruthy();
    expect(getByText(root, /chose not to reply anything/)).toBeTruthy();
    expect(queryByText(root, "NO_REPLY")).toBeNull();
  };
  await waitFor(check);
  pending.shift()!({ id: "m_2", timestamp: started, text, reasoning: [], toolCalls: calls, parts });
  await waitFor(check);
});

it("does not call a multiline final answer ending in NO_REPLY silent while detail is loading", async () => {
  const calls = runCalls().slice(0, 1);
  const { frame } = mount(() => new Promise<FeedDetail>(() => {}), "full");
  const reply = "To stay quiet, answer with\nNO_REPLY";
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: "Checking the tray.\n" + reply, reply, toolCallCount: calls.length }]);
  await waitFor(() => getByText(root, "Checking the tray."));
  expect(queryByText(root, /chose not to reply anything/)).toBeNull();
  expect(root.textContent).toContain("To stay quiet, answer with");
});

it("shows the settled final reply, not the last live draft, while detail is still loading", async () => {
  const calls = runCalls().slice(0, 1);
  const live: FeedLive = {
    runId: "orchard", toolCalls: calls, reasoning: [], text: "Checking the tray.\nDraft",
    parts: [narrate("Checking the tray."), { type: "tool", call: calls[0] }, narrate("Draft")],
  };
  const { frame } = mount(() => new Promise<FeedDetail>(() => {}), "full");
  frame([], live);
  await waitFor(() => getByText(root, "Draft"));
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: "Checking the tray.\nNO_REPLY", reply: "NO_REPLY", toolCallCount: 1 }], null);
  await waitFor(() => getByText(root, /chose not to reply anything/));
  expect(getByText(root, "Checking the tray.")).toBeTruthy();
  expect(queryByText(root, "Draft")).toBeNull();
});

it("shows a changed settled final reply in place of the live draft while detail is loading", async () => {
  const calls = runCalls().slice(0, 1);
  const live: FeedLive = {
    runId: "orchard", toolCalls: calls, reasoning: [], text: "Checking the tray.\nDraft",
    parts: [narrate("Checking the tray."), { type: "tool", call: calls[0] }, narrate("Draft")],
  };
  const { frame } = mount(() => new Promise<FeedDetail>(() => {}), "full");
  frame([], live);
  await waitFor(() => getByText(root, "Draft"));
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: "Checking the tray.\nTray is fine.", reply: "Tray is fine.", toolCallCount: 1 }], null);
  await waitFor(() => getByText(root, "Tray is fine."));
  expect(queryByText(root, "Draft")).toBeNull();
});

it("puts the settled final reply after a trailing tool call, before and after detail arrives", async () => {
  const calls = runCalls().slice(0, 1);
  const parts: FeedPart[] = [narrate("Checking"), { type: "tool", call: calls[0] }];
  const live: FeedLive = { runId: "orchard", toolCalls: calls, reasoning: [], text: "Checking", parts };
  const pending: ((detail: FeedDetail) => void)[] = [];
  const { frame } = mount(() => new Promise<FeedDetail>((resolve) => pending.push(resolve)), "full");
  frame([], live);
  await waitFor(() => getByText(root, "Checking"));
  const text = "Checking\nDone";
  frame([{ id: "m_2", role: "assistant", timestamp: started, text, toolCallCount: 1 }], null);
  await waitFor(() => getByText(root, "Done"));
  const check = () => expectOrder(getByText(root, "Checking"), activityDisclosure(root, /tool call/), getByText(root, "Done"));
  check();
  await waitFor(() => expect(pending).toHaveLength(1));
  pending.shift()!({ id: "m_2", timestamp: started, text, reasoning: [], toolCalls: calls, parts: [...parts, narrate("Done")] });
  await waitFor(() => expect(root.querySelector(".feed-row")).toBeTruthy());
  await waitFor(check);
  expect(root.textContent!.match(/Done/g)).toHaveLength(1);
});

it("shows only activity for an empty settled reply, while detail is pending and after it resolves", async () => {
  const calls = runCalls().slice(0, 1);
  const parts: FeedPart[] = [narrate("Checking"), { type: "tool", call: calls[0] }, { type: "thinking", thinking: "Hmm" }];
  const live: FeedLive = { runId: "orchard", toolCalls: calls, reasoning: ["Hmm"], text: "Checking", parts };
  const pending: ((detail: FeedDetail) => void)[] = [];
  const { frame } = mount(() => new Promise<FeedDetail>((resolve) => pending.push(resolve)), "full");
  frame([], live);
  await waitFor(() => getByText(root, "Checking"));
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: "", toolCallCount: 1 }], null);
  await waitFor(() => expect(queryByText(root, "Checking")).toBeNull());
  await waitFor(() => expect(pending).toHaveLength(1));
  pending.shift()!({ id: "m_2", timestamp: started, text: "", reasoning: ["Hmm"], toolCalls: calls, parts: [{ type: "tool", call: calls[0] }, { type: "thinking", thinking: "Hmm" }] });
  await waitFor(() => expect(root.querySelector(".feed-row")).toBeTruthy());
  expect(queryByText(root, "Checking")).toBeNull();
});

it("shows Steering across the pending echo and Steered when the turn ends", () => {
  const { frame, addPendingSend } = mount(async () => { throw new Error("no detail"); }, "simple", false, { agentName: "Iris" });
  const first: FeedItem = { id: "m_1", role: "user", sender: "Local user", timestamp: started, text: "Check the orchard" };
  const followUp: FeedItem = { ...first, id: "m_2", timestamp: later, text: "Start with the pears", inTurn: "steer" };
  const live = { text: "", reasoning: [], toolCalls: [] };

  frame([first], live);
  addPendingSend("Start with the pears");
  const pending = getByText(root, "Steering");
  expect(pending.parentElement?.textContent).not.toContain("Local user");
  expect(pending.getAttribute("title")).toBe("Sent into Iris's current turn. Iris reads it before the next step.");
  expect(pending.querySelector(".lucide-corner-down-right")).toBeTruthy();

  frame([first, followUp, { id: "m_3", role: "seam", timestamp: later, text: "Context compacted", reason: "threshold", carried: { firstKept: "m_2", indexed: 0 } }], live);
  const placed = getByText(root, "Steering");
  expectOrder(getByText(root, "Start with the pears"), placed);
  expect(placed.parentElement?.textContent).toBe("Steering");
  frame([first, followUp]);
  expect(queryByText(root, "Steering")).toBeNull();
  expect(getByText(root, "Steered").getAttribute("title")).toBe(pending.getAttribute("title"));
});

it("shows a queue downgrade in the pending footer and removes it when placed", () => {
  const { frame, addPendingSend } = mount(async () => { throw new Error("no detail"); }, "simple", false, { agentName: "Iris" });
  frame([], { text: "", reasoning: [], toolCalls: [] });
  const pending = addPendingSend("Start over", "interrupt");
  const interrupting = getByText(root, "Interrupting");
  expect(interrupting.getAttribute("title")).toBe("Stopped Iris's current turn. It starts again from this message.");
  expect(interrupting.querySelector(".lucide-hand")).toBeTruthy();

  pending.setInTurn("queue");
  expect(queryByText(root, "Interrupting")).toBeNull();
  const queued = getByText(root, "Queued");
  expect(queued.querySelector(".lucide-clock")).toBeTruthy();
  expect(queued.getAttribute("title")).toBe("Iris answers this after finishing the current turn.");

  frame([{ id: "m_1", role: "user", sender: "Local user", timestamp: later, text: "Start over" }]);
  expect(queryByText(root, "Queued")).toBeNull();
  expect(getByText(root, "Start over")).toBeTruthy();
});

it.each([false, true])("only shows the stored interrupt label outside rooms (room: %s)", (room) => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple", room,
    room ? { userAvatar: () => <span>Avatar</span> } : {});
  frame([{ id: "m_1", role: "user", sender: "Local user", timestamp: later, text: "Start over", inTurn: "interrupt" }]);
  if (room) {
    expect(getByText(root, "Avatar")).toBeTruthy();
    expect(queryByText(root, "Interrupted the agent")).toBeNull();
  } else {
    const label = getByText(root, "Interrupted the agent");
    expect(label.querySelector(".lucide-hand")).toBeTruthy();
    expect(label.getAttribute("title")).toBe("Stopped the agent's current turn. It starts again from this message.");
  }
});

it("shows a room completion with a status and duration and no disclosure control", async () => {
  const chat = mount(async () => { throw new Error("no stored detail"); }, "simple", true);
  chat.frame([{
    id: "r_2", role: "event", kind: "subagent-completion", timestamp: 1000,
    label: "North tally", status: "error", durationMs: 12000, text: "Subagent North tally failed in 12 s.",
  }]);
  await waitFor(() => expect(getByRole(root, "img", { name: /failed/i })).toBeTruthy());
  expect(root.textContent).toContain("Subagent North tally failed");
  expect(root.textContent).toContain("0m 12s");
  expect(queryByRole(root, "button", { name: /north tally|copy run id/i })).toBeNull();
});

it("gives a custom user row the room thumbnails followed by its caption and document names", () => {
  const chat = mount(async () => { throw new Error("no stored detail"); }, "simple", true, {
    resolveUserAttachmentUrl: (image) => "/api/rooms/orchard/files/" + image.fileId,
    userContent: (_item, images) => <>
      <UserImageThumbnails images={images?.thumbs() ?? []} onError={(file) => images?.fail(file)}
        resolveUrl={images?.resolveUrl} />
      <p>{images?.text() ?? _item().text}</p>
    </>,
  });
  chat.frame([sent("Check the orchard.\n\nAttachments: tree.png, notes.md", [
    { fileId: "room-tree", filename: "tree.png", mimeType: "image/png" },
    { fileId: "room-notes", filename: "notes.md", mimeType: "text/markdown" },
  ])]);
  const image = getByRole(root, "img", { name: "tree.png" });
  expect(image.getAttribute("src")).toBe("/api/rooms/orchard/files/room-tree");
  expectOrder(image, getByText(root, "Check the orchard. Attachments: notes.md"));
  fireEvent.error(image);
  expect(getByText(root, "Check the orchard. Attachments: tree.png, notes.md")).toBeTruthy();
});

it.each([
  ["slack", "Slack"],
  ["discord", "Discord"],
  ["mattermost", "Mattermost"],
] as const)("attributes a %s DM above the message and leaves web messages unlabelled", (surface, name) => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple");
  frame([
    { id: "dm", role: "user", timestamp: started, sender: "Orchard keeper", text: "Check the pears.", surface },
    { id: "web", role: "user", timestamp: later, sender: "Orchard keeper", text: "Check the plums.", surface: "web" },
  ]);
  const source = getByText(root, `via ${name} · DM`);
  expectOrder(getByRole(root, "img", { name }), source);
  expectOrder(source, getByText(root, "Check the pears."));
  expect(getAllByText(root, /^via .* · DM$/)).toEqual([source]);
});

it("keeps the room sender head when a message arrives from Slack", () => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple", true, {
    userAvatar: () => <span>Avatar</span>,
  });
  frame([{ id: "dm", role: "user", timestamp: started, sender: "Orchard keeper", text: "Check the pears.", surface: "slack" }]);
  const origin = getByText(root, "Slack");
  expect(origin.querySelector('img[alt=""]')?.getAttribute("src")).toMatch(/slack\.svg/);
  expectOrder(getByText(root, "Avatar"), getByText(root, "Orchard keeper"), origin, getByRole(root, "time"));
  expect(queryByText(root, "slack")).toBeNull();
  expect(queryByText(root, "via Slack · DM")).toBeNull();
});

it.each([true, false])("places the sender in the time tooltip and respects thread availability (%s)", (canBranch) => {
  const branch = vi.fn();
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple", false, {
    showUserActions: true, onStartThread: canBranch ? branch : undefined,
  });
  frame([{ id: "dm", role: "user", timestamp: new Date(2026, 9, 1, 10).getTime(), sender: "Orchard keeper", text: "Check the pears." }]);
  const time = getByRole(root, "time");
  expect(time.title).toMatch(/^Orchard keeper · Thursday, October 1, 2026/);
  expect(queryByText(root, /Orchard keeper/)).toBeNull();
  const copy = getByRole(root, "button", { name: "Copy message" });
  expectOrder(getByText(root, "Check the pears."), time, copy);
  const thread = queryByRole(root, "button", { name: "Start a thread from here" });
  if (canBranch) {
    expectOrder(copy, thread!);
    fireEvent.click(thread!);
    expect(branch).toHaveBeenCalledWith("dm");
  } else {
    expect(thread).toBeNull();
  }
});

it("loads a timed thought-only answer and retains a disclosure opened live", async () => {
  const part = { type: "thinking", thinking: "**Preparing a summary**\n\nCheck the totals.", startedAt: started,
    endedAt: started + 3_000 } as const;
  const detail: FeedDetail = { id: "thought-only", timestamp: finished, text: "The totals agree.",
    reasoning: [part.thinking], toolCalls: [], parts: [part, { type: "text", text: "The totals agree.", timestamp: finished }] };
  const load = vi.fn(async () => detail);
  const { frame } = mount(load, "full");
  frame([], { text: "", reasoning: [part.thinking], toolCalls: [], parts: [{ ...part, endedAt: undefined }] });
  fireEvent.click(getAllByText(root, "Preparing a summary…")[0].closest("summary")!);
  const thought = activityDisclosure(root, "Preparing a summary");
  fireEvent.click(thought);
  frame([{ ...detail, role: "assistant", toolCallCount: 0, hasTrace: true }]);
  await waitFor(() => expect(load).toHaveBeenCalledWith(detail.id, expect.any(AbortSignal)));
  expect((await waitFor(() => getByText(root, "Thought for 3.0s"))).closest("details")?.open).toBe(true);
  expect(getByText(root, /Check the totals/).closest("details")?.open).toBe(true);
  dispose?.();
  const fresh = mount(load, "full");
  fresh.frame([{ ...detail, role: "assistant", toolCallCount: 0, hasTrace: true }]);
  expect((await waitFor(() => getByText(root, "Thought for 3.0s"))).closest("details")?.open).toBe(false);
});

it("renders CLI stop history and preview after hard reload", async () => {
  const calls: FeedToolCall[] = [
    { id: "done", name: "run_command", status: "done", isError: false, arguments: { command: "pwd" },
      label: "Checking the folder", startedAt: started, endedAt: started + 400, result: { text: "/workspace" } },
    { id: "stop", name: "run_command", status: "error", isError: true, stopped: true,
      label: "Exporting the report", startedAt: started + 900 },
  ];
  const detail: FeedDetail = { id: "stopped-cli", timestamp: finished, text: "", reasoning: [], toolCalls: calls,
    parts: calls.map((call) => ({ type: "tool", call })) };
  const chat = mount(async () => detail, "full");
  chat.frame([{ ...detail, role: "assistant", toolCallCount: 2, hasTrace: true, stopped: true }]);
  fireEvent.click(await waitFor(() => activityDisclosure(root, "Stopped after 0.4s · 2 tool calls")));
  fireEvent.click(activityDisclosure(root, "Checking the folder"));
  expect(getByText(root, "/workspace", { selector: "pre" })).toBeTruthy();
  expect(getAllByText(root, "Stopped")).toHaveLength(2);
  expect(queryByText(root, "Failed")).toBeNull();
});

it("uses Nova for an active plan step and keeps its settled unfinished status", () => {
  const { frame } = mount(noLoad, "full");
  const plan: FeedLive["plan"] = { steps: [{ id: "current", status: "in_progress", text: "Check totals", note: "September" }] };
  frame([], { text: "", toolCalls: [], reasoning: [], activity: "Reading statements", plan });
  expect(activityDisclosure(root, "Reading statements…")).toBeTruthy();
  expect(getByRole(root, "img", { name: "In progress" }).querySelector("canvas")).toBeTruthy();
  expect(getByText(root, "September")).toBeTruthy();
  frame([{ id: "answer", role: "assistant", text: "Checked.", plan, timestamp: finished, toolCallCount: 0 }]);
  expect(getByRole(root, "img", { name: "Not finished" }).querySelector("canvas")).toBeNull();
});

it("keeps a view-bearing child and a later sibling beneath the same Code Mode parent", async () => {
  const parent: FeedToolCall = { ...scan, id: "batch", name: "codemode" };
  const child = { ...file, parentToolCallId: parent.id };
  const sibling = { ...scan, id: "totals", name: "check_totals", parentToolCallId: parent.id, result: { text: "Totals agree" } };
  const calls = [parent, child, sibling];
  const detail: FeedDetail = { id: "m_batch", timestamp: finished, text: "Checked.", reasoning: [],
    toolCalls: calls, parts: calls.map((call) => ({ type: "tool", call })) };
  const { frame, openMap } = mount(async () => detail, "full");
  frame([{ ...detail, role: "assistant", toolCallCount: 3 }]);
  const trace = await waitFor(() => activityDisclosure(root, "Worked · 3 tool calls"));
  fireEvent.click(trace);
  openMap();
  expectOrder(getByText(root, "codemode"), getByText(root, "send_file"), getByText(root, "check_totals"),
    getByRole(root, "button", { name: /orchard\.png/ }));
  expect(activityDisclosures(root, /Worked/)).toHaveLength(1);
});

it("keeps the timed live thought and its open rail when a partial assistant item arrives before detail", async () => {
  const first: FeedPart = { type: "thinking", thinking: "**Review the orchard**\n\nCheck the pears.", startedAt: started };
  const chat = mount(() => new Promise<FeedDetail>(() => {}), "full");
  chat.frame([], { text: "", reasoning: [first.thinking], toolCalls: [], parts: [first] });
  fireEvent.click(activityDisclosure(root, "Review the orchard…"));
  fireEvent.click(activityDisclosure(root, "Review the orchard"));
  chat.frame([{ id: "m_review", role: "assistant", text: "", timestamp: finished, toolCallCount: 0, hasTrace: true }],
    { text: "", reasoning: [first.thinking], toolCalls: [], parts: [first] });
  expect(activityDisclosure(root, "Review the orchard…").closest("details")?.open).toBe(true);
  expect(getByRole(root, "time").textContent).toMatch(/s$/);
  expect(getByText(root, /Check the pears/).closest("details")?.open).toBe(true);
  const call = { ...scan, status: "running" as const, label: "Checking the trees" };
  const draft: FeedPart = { type: "text", text: "The pears", timestamp: started };
  const message: FeedItem = { id: "m_review", role: "assistant", text: "", timestamp: finished, toolCallCount: 0, hasTrace: true };
  chat.frame([message], { text: draft.text, reasoning: [first.thinking], toolCalls: [], parts: [first, draft] });
  const reply = { ...draft, text: "The pears are healthy." };
  chat.frame([message], { text: reply.text, reasoning: [first.thinking], toolCalls: [call],
    parts: [first, reply, { type: "tool", call }] });
  expect(getByText(root, reply.text)).toBeTruthy();
  expect(queryByText(root, draft.text)).toBeNull();
  expect(activityDisclosure(root, "Checking the trees…")).toBeTruthy();
  expect(getByText(root, /Check the pears/).closest("details")?.open).toBe(true);

});

it("keeps separately timed narration in order when live parts reset for the next generation", () => {
  const opening: FeedPart = { type: "text", text: "Checking", timestamp: started };
  const followup: FeedPart = { type: "text", text: "Checking totals", timestamp: later };
  const second = { ...scan, id: "count", name: "count_pears", status: "running" as const, label: "Counting pears" };
  const chat = mount(() => new Promise<FeedDetail>(() => {}), "full");
  chat.frame([], { text: opening.text, reasoning: [], toolCalls: [scan], parts: [opening, { type: "tool", call: scan }] });
  chat.frame([{ id: "m_rounds", role: "assistant", text: opening.text, timestamp: started, toolCallCount: 1 }],
    { text: followup.text, reasoning: [], toolCalls: [second], parts: [followup, { type: "tool", call: second }] });
  expectOrder(getByText(root, opening.text), activityDisclosure(root, "Worked · 1 tool call"),
    getByText(root, followup.text), activityDisclosure(root, "Counting pears…"));
});

it("holds the place of the activity line until the detail loads", async () => {
  const pending = Promise.withResolvers<FeedDetail>();
  const { frame } = mount(() => pending.promise, "full");
  frame([{ id: "m_2", role: "assistant", timestamp: started, text: "Forty pears.", toolCallCount: 1 }]);
  expect(root.querySelectorAll(".yp-activity__line")).toHaveLength(1);
  expect(getByText(root, "Worked")).toBeTruthy();
  pending.resolve({ id: "m_2", timestamp: started, text: "Forty pears.", reasoning: [], toolCalls: [scan],
    parts: [{ type: "tool", call: scan }, { type: "text", text: "Forty pears.", timestamp: started }] });
  await waitFor(() => expect(getByText(root, "Worked · 1 tool call")).toBeTruthy());
  expect(root.querySelectorAll(".yp-activity__line")).toHaveLength(1);
});

it("draws the last rows first and the older rows when idle, or at once for a jump", async () => {
  let runIdle = () => {};
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { runIdle = callback; return 1; });
  root.style.overflowY = "auto";
  Object.defineProperties(root, { clientHeight: { value: 100 }, scrollHeight: { value: 1000 } });
  const items = Array.from({ length: 30 }, (_, index): FeedItem =>
    ({ id: `m_${index}`, role: "user", sender: "Ada", timestamp: started + index, text: `Message ${index}` }));
  const drawn = () => [...root.querySelectorAll<HTMLElement>("[data-feed-message]")].map((row) => row.dataset.feedMessage);
  mount(async () => { throw new Error("no detail"); }, "full", false, { tailFirst: true }).frame(items);
  expect(drawn()).toEqual(items.slice(-6).map(({ id }) => id));
  runIdle();
  await waitFor(() => expect(drawn()).toEqual(items.map(({ id }) => id)));

  dispose?.();
  const second = mount(async () => { throw new Error("no detail"); }, "full", false, { tailFirst: true });
  second.frame(items);
  expect(drawn()).toHaveLength(6);
  second.flashMessage("m_1");
  expect(drawn()).toHaveLength(30);
});

it("draws short rows only until they fill the first view", () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  root.style.overflowY = "auto";
  const drawn = () => [...root.querySelectorAll<HTMLElement>("[data-feed-message]")].map((row) => row.dataset.feedMessage);
  // The height follows the rows that are in the page, as in a browser: 18 rows pass three views.
  Object.defineProperties(root, { clientHeight: { value: 100 }, scrollHeight: { get: () => drawn().length * 21 } });
  const items = Array.from({ length: 30 }, (_, index): FeedItem =>
    ({ id: `m_${index}`, role: "user", sender: "Ada", timestamp: started + index, text: `Message ${index}` }));
  mount(async () => { throw new Error("no detail"); }, "full", false, { tailFirst: true }).frame(items);
  expect(drawn()).toEqual(items.slice(-18).map(({ id }) => id));
});

it("keeps the feed in place when a sent message is stored and its turn goes live", () => {
  const { frame, addPendingSend } = mount(async () => { throw new Error("no detail"); }, "simple", false, { showUserActions: true });
  frame([]);
  // What gives the feed its height: each row, its parts, and the working line inside its answer row.
  const layout = () => [...root.querySelectorAll(".feed-row")].map((row) => [
    row.classList.contains("direct-feed-row"), row.classList.contains("feed-user-row"),
    [...row.children].filter((part) => !part.matches(".feed-day")).map((part) => part.classList[0]),
  ]);
  addPendingSend("Count the pears");
  const pending = layout();
  expect(pending).toEqual([[true, true, ["message", "feed-user-actions"]], [true, false, ["yp-activity"]]]);
  frame([{ id: "m_count", role: "user", sender: "Owner", text: "Count the pears", timestamp: Date.now(), surface: "web" }],
    { runId: "count", text: "", reasoning: [], toolCalls: [] });
  expect(layout()).toEqual(pending);
  // The live line replaces the waiting one, so its label must not fade in again.
  expect(root.querySelector(".yp-activity")!.hasAttribute("data-settled")).toBe(true);
});

const head = { name: "Lead", avatar: () => <>(face)</> };

it("names the sender once at the top of a reply, and again above text after worker rows", async () => {
  const call: FeedToolCall = { id: "survey", name: "subagent", status: "done", isError: false,
    arguments: { action: "start", label: "Survey", prompt: "Check the orchard." } };
  const detail: FeedDetail = { id: "m_answer", timestamp: finished, text: "Starting.\nStill starting.\nStarted.", reasoning: [],
    toolCalls: [call], parts: [{ type: "text", text: "Starting.", timestamp: finished }, { type: "text", text: "Still starting.", timestamp: finished },
      { type: "tool", call }, { type: "text", text: "Started.", timestamp: finished }] };
  vi.mocked(fetchChatSubagents).mockResolvedValueOnce({ items: [{
    id: "survey-run", toolCallId: call.id, label: "Survey", cwd: "/tmp", prompt: "", status: "done", mode: "async",
    startedAt: "2026-10-01T10:00:00.000Z", finishedAt: "2026-10-01T10:00:42.000Z", updates: [],
  }] });
  const { frame } = mount(async () => detail, "simple", false, { head }, true);
  frame([{ ...detail, role: "assistant", toolCallCount: 1 }]);
  await waitFor(() => expect(root.textContent).toMatch(
    /\(face\)Lead\s*Starting\..*Still starting\..*Subagent\s*Survey\s*finished.*\(face\)Lead\s*Started\./s));
  expect(getAllByText(root, "Lead")).toHaveLength(2);
});

it("names the sender over the waiting row and the running reply, and on no message of the person", () => {
  const { frame } = mount(async () => { throw new Error("no detail"); }, "simple", false, { head, sending: true });
  frame([{ id: "m_1", role: "user", sender: "Local user", timestamp: started, text: "Survey the orchard" }]);
  expect(getAllByText(root, "Lead")).toHaveLength(1);
  frame([{ id: "m_1", role: "user", sender: "Local user", timestamp: started, text: "Survey the orchard" }],
    { runId: "turn", text: "Looking.", reasoning: [], toolCalls: [] });
  expect(root.textContent).toMatch(/Survey the orchard.*Lead\s*Looking\./s);
  expect(getAllByText(root, "Lead")).toHaveLength(1);
});

it("calls a running, finished and reported run a worker, without the word subagent", async () => {
  const call = (id: string, label: string): FeedToolCall => ({ id, name: "subagent", status: "done", isError: false,
    arguments: { action: "start", label, prompt: "Count." } });
  const calls = [call("a", "refund-tests"), call("b", "refund-check")];
  const detail: FeedDetail = { id: "m_answer", timestamp: finished, text: "", reasoning: [], toolCalls: calls,
    parts: calls.map((item) => ({ type: "tool" as const, call: item })) };
  const run = { cwd: "/tmp", prompt: "Count.", mode: "async" as const, startedAt: "2026-10-01T10:00:00.000Z" };
  vi.mocked(fetchChatSubagents).mockResolvedValueOnce({ items: [
    { ...run, id: "run-a", toolCallId: "a", label: "refund-tests", status: "running",
      updates: [{ at: run.startedAt, kind: "text", text: "Listing the refund cases" }] },
    { ...run, id: "run-b", toolCallId: "b", label: "refund-check", status: "done", finishedAt: "2026-10-01T10:06:00.000Z", updates: [] },
  ] });
  const { frame } = mount(async () => detail, "simple", false, { workers: true }, true);
  frame([{ ...detail, role: "assistant", toolCallCount: 2 },
    { id: "r", role: "event", kind: "subagent", run: "run-c", attempt: "1", label: "invoice-check", status: "done", text: "", timestamp: finished },
    { id: "r2", role: "event", kind: "subagent", run: "run-b", attempt: "1", label: "refund-report", status: "done", text: "", timestamp: finished }]);
  await waitFor(() => {
    for (const name of [/refund-tests.*Listing the refund cases/, /refund-check finished in 6m 00s/,
      /invoice-check finished(?! in)/, /refund-report finished in 6m 00s/]) expect(getByRole(root, "button", { name })).toBeTruthy();
  });
  expect(root.textContent).not.toMatch(/subagent/i);
  const running = getByRole(root, "button", { name: /Listing the refund cases/ });
  fireEvent.click(running);
  expect(getByRole(root, "button", { name: "Stop worker" })).toBeTruthy();
  expect(queryByRole(root, "button", { name: "Stop subagent" })).toBeNull();
});

const sendResult = { status: "sent", project: { id: "billing", title: "Billing tests" }, link: "/chat/lead?thread=t-1",
  summary: "Do invoice webhooks first" };
const send = (result: object = sendResult, extra: Partial<FeedToolCall> = {}): FeedToolCall => ({ id: "pass", name: "project_send",
  status: "done", isError: false, endedAt: later, result: { text: JSON.stringify(result) }, ...extra });

/** A stored answer that made these calls, with its reply. */
function answered(calls: FeedToolCall[], room = false) {
  const detail: FeedDetail = { id: "m_sent", timestamp: finished, text: "Message sent.", reasoning: [], toolCalls: calls,
    parts: [...calls.map((call) => ({ type: "tool" as const, call })), { type: "text", text: "Message sent.", timestamp: finished }] };
  const chat = mount(async () => detail, "simple", room);
  chat.frame([{ ...detail, role: "assistant", toolCallCount: calls.length }]);
  return chat;
}
const settledTrace = () => waitFor(() => expect(root.textContent).toContain("Worked · 1 step"));
const openProject = () => queryByRole(root, "link", { name: "Open project" });

it("shows where a passed-on instruction went, between the activity and the reply", async () => {
  answered([send()]);
  const link = await waitFor(() => getByRole(root, "link", { name: "Open project" }));
  expect(link.getAttribute("href")).toBe("/chat/lead?thread=t-1");
  const line = link.closest(".feed-project-send")!;
  expect(line.textContent).toContain("Sent to Billing tests·Do invoice webhooks first·Open project");
  expect(line.querySelector("time")!.getAttribute("datetime")).toBe("2026-10-01T10:03:00.000Z");
  expectOrder(root.querySelector(".yp-activity")!, line, getByText(root, "Message sent."));
});

it("shows the line for a send inside codemode", async () => {
  const parent: FeedToolCall = { ...scan, id: "batch", name: "codemode", result: { text: "console output" } };
  answered([parent, send(sendResult, { id: "batch/c1", parentToolCallId: "batch", arguments: undefined })]);
  await waitFor(() => expect(openProject()).not.toBeNull());
  expect(root.querySelectorAll(".feed-project-send")).toHaveLength(1);
});

it("draws no line for a send that an earlier call already made", async () => {
  answered([send({ project: sendResult.project, link: sendResult.link, duplicate: true,
    note: "An earlier call already sent this. Nothing new was sent." })]);
  await settledTrace();
  expect(openProject()).toBeNull();
  expect(root.textContent).not.toContain("Sent to");
});

it("keeps a failed send as a normal failed step", async () => {
  answered([send(undefined, { status: "error", isError: true, result: { text: "Project Billing tests is archived." } })]);
  await waitFor(() => expect(root.textContent).toContain("1 step"));
  fireEvent.click(root.querySelector<HTMLElement>(".yp-activity summary")!);
  await waitFor(() => expect(root.textContent).toContain("Failed"));
  expect(root.querySelector(".feed-project-send")).toBeNull();
});

it("shows the line while the turn still runs, from the detail of its stored round", async () => {
  const call = send();
  const detail: FeedDetail = { id: "m_sent", timestamp: finished, text: "", reasoning: [], toolCalls: [call],
    parts: [{ type: "tool", call }] };
  // A live frame has the state of a call, without its result.
  const liveCall = { ...call, result: undefined };
  const live = (status: FeedToolCall["status"]): FeedLive => ({ runId: "turn", text: "", reasoning: [],
    toolCalls: [{ ...liveCall, status }], parts: [{ type: "tool", call: { ...liveCall, status } }] });
  let stored = false;
  const chat = mount(async () => stored ? detail : { ...detail, toolCalls: [liveCall], parts: [{ type: "tool", call: liveCall }] }, "simple");
  const item: FeedItem = { id: "m_sent", role: "assistant", text: "", timestamp: finished, toolCallCount: 1 };
  chat.frame([item], live("running"));
  await waitFor(() => expect(root.querySelector(".yp-activity")).not.toBeNull());
  expect(openProject()).toBeNull();
  stored = true;
  chat.frame([item], live("done"));
  await waitFor(() => expect(openProject()).not.toBeNull());
});

it("gives a room the line without Open project, as other members cannot open the chat", async () => {
  answered([send()], true);
  await waitFor(() => expect(root.textContent).toContain("Sent to Billing tests·Do invoice webhooks first"));
  expect(openProject()).toBeNull();
});

const passedOn: Extract<FeedItem, { role: "user" }> = { id: "m_passed", role: "user", sender: "Grug", surface: "web", timestamp: started,
  text: "Do invoice webhooks first.", agent: { id: "grug", for: "Thinh" } };
const listAgents = (...agents: object[]) => {
  clearCached();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(agents)));
};
const picture = () => root.querySelector<HTMLImageElement>(".feed-agent-face img");

it("shows a message of an agent under its picture and name, for the person, with the time", async () => {
  listAgents({ id: "grug", name: "Grug", avatar: "/api/agents/grug/avatar" });
  mount(noLoad, "simple", false, { showUserActions: true }).frame([passedOn]);
  const name = getByText(root, "Grug", { selector: "strong" });
  const head = name.parentElement!;
  expect(head.textContent).toMatch(/^Grug\s*for Thinh · /);
  expect(head.querySelector("time")!.getAttribute("datetime")).toBe("2026-10-01T10:00:00.000Z");
  expect(getByText(root, "Do invoice webhooks first.")).toBeTruthy();
  await waitFor(() => expect(picture()!.getAttribute("src")).toBe("/api/agents/grug/avatar"));
  expect(root.querySelector(".message.user")).toBeNull();
  expect(root.querySelector(".feed-user-row")).toBeNull();
  expect(getByRole(root, "button", { name: "Copy message" })).toBeTruthy();
});

it("gives an agent that the list does not have the default picture", async () => {
  listAgents({ id: "pom", name: "Pom", avatar: "/api/agents/pom/avatar" });
  mount(noLoad, "simple").frame([passedOn]);
  await waitFor(() => expect(picture()!.getAttribute("src")).toMatch(/^data:image\/svg/));
});

it("leaves a message of the person on the right, without a picture or a name", () => {
  mount(noLoad, "simple").frame([{ ...passedOn, id: "m_own", sender: "Thinh", agent: undefined }]);
  expect(root.querySelector(".feed-user-row .message.user")!.textContent).toContain("Do invoice webhooks first.");
  expect(root.querySelector(".feed-agent-face")).toBeNull();
  expect(queryByText(root, "Thinh", { selector: "strong" })).toBeNull();
});

// ALG-1296: the line of a trigger. Web seam of the issue's "Testing Decisions" (Pom: "spec accepted as groomed").
const wake: Extract<FeedItem, { role: "user" }> = { id: "m_wake", role: "user", sender: "PR check failed", surface: "web", timestamp: started,
  text: "Handle it.\n\n(Mage: woke)\n\n<b>bold</b> [link](https://example.test) <img src=x>\n  indented",
  trigger: { kind: "webhook", about: "<b>#215</b> [x](y) <img src=x>" } };
const wakeLine = () => getByRole(root, "button", { name: /woke this project/ });

it("shows a wake-up as one closed line with the icon of its kind, in place of a bubble", () => {
  mount(noLoad, "simple", false, { showUserActions: true, onStartThread: () => {} }).frame([{ ...wake, inTurn: "steer" }, { ...wake, id: "m_tick", sender: "Daily 08:00", trigger: { kind: "schedule" } }]);
  const [called, ticked] = getAllByRole(root, "button", { name: /woke this project/ }) as [HTMLElement, HTMLElement];
  // The signs of the short text show as they are, and nothing of the stored text shows.
  expect(called.textContent).toContain("PR check failed woke this project · <b>#215</b> [x](y) <img src=x>");
  expect(called.querySelector("b")!.textContent).toBe("PR check failed");
  expect(called.querySelectorAll("b, a, img")).toHaveLength(1);
  expect(called.querySelector("time")!.getAttribute("datetime")).toBe("2026-10-01T10:00:00.000Z");
  expect(called.getAttribute("aria-expanded")).toBe("false");
  expect(called.querySelector(".lucide-webhook")).not.toBeNull();
  expect(ticked.querySelector(".lucide-calendar-clock")).not.toBeNull();
  expect(ticked.textContent).toContain("Daily 08:00 woke this project");
  expect(ticked.textContent).not.toContain("·");
  expect(root.textContent).not.toContain("Handle it.");
  expect(root.querySelector(".message.user")).toBeNull();
  expect(root.querySelector(".feed-user-row")).toBeNull();
  expect(queryByRole(root, "button", { name: "Copy message" })).toBeNull();
  expect(queryByRole(root, "button", { name: "Start a thread from here" })).toBeNull();
  expect(root.textContent).not.toContain("Steered");
  // The name that a screen reader says: the label, the words and the time.
  const time = called.querySelector("time")!.textContent!;
  expect(getByRole(root, "button", { name: (name) => name.startsWith("PR check failed woke this project") && name.endsWith(time) })).toBe(called);
});

it("opens a wake-up to its full stored text, as plain text with its line breaks", () => {
  mount(noLoad, "simple").frame([wake]);
  fireEvent.click(wakeLine());
  expect(wakeLine().getAttribute("aria-expanded")).toBe("true");
  const body = root.querySelector(".feed-trigger .feed-subagent-details p")!;
  expect(body.textContent).toBe("Handle it.\n\n(Mage: woke)\n\n<b>bold</b> [link](https://example.test) <img src=x>\n  indented");
  expect(body.children).toHaveLength(0);
  fireEvent.click(wakeLine());
  expect(root.querySelector(".feed-trigger .feed-subagent-details")).toBeNull();
});

const drawnSource = 'root = Stack([h, d])\nh = Heading("Seed order")\nd = Details([why], "Why")\nwhy = Text("Frost.")';
const drawnReply = `Before.\n\n\`\`\`openui-lang\n${drawnSource}\n\`\`\`\n\nAfter.`;
const reply = (text: string, extra: Partial<Extract<FeedItem, { role: "assistant" }>> = {}): FeedItem =>
  ({ id: "m_1", role: "assistant", timestamp: finished, text, toolCallCount: 0, ...extra });
const noDetail = async () => { throw new Error("no detail"); };

it("draws the block of a reply in a private chat, and leaves the message of the person as code", async () => {
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true });
  frame([{ id: "m_0", role: "user", sender: "Local user", timestamp: started,
    text: '```openui-lang\nroot = Heading("From me")\n```' }, reply(drawnReply)]);
  await waitFor(() => getByRole(root, "heading", { name: "Seed order" }));
  expect(queryByRole(root, "heading", { name: "From me" })).toBeNull();
  expect(getByText(root, 'root = Heading("From me")')).toBeTruthy();
});

it("keeps a block as code in a room reply and in a subagent report", async () => {
  const room = mount(noDetail, "simple", true);
  room.frame([reply(drawnReply), { id: "r", role: "event", kind: "subagent", run: "run-a", attempt: "1", label: "survey",
    status: "done", text: '```openui-lang\nroot = Heading("From a worker")\n```', timestamp: finished }]);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: /survey/ })));
  await waitFor(() => expect(root.querySelectorAll("pre code")).toHaveLength(2));
  expect(queryByRole(root, "heading", { name: /Seed order|From a worker/ })).toBeNull();
});

it("builds up a live reply, and keeps an opened Details when the run ends", async () => {
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true });
  frame([], { runId: "turn", text: "Before.\n\n```openui-lang\nroot = Stack([h, d])\nh = Heading(\"Seed order\")\n", reasoning: [], toolCalls: [] });
  await waitFor(() => getByRole(root, "heading", { name: "Seed order" }));
  expect(queryByText(root, "A part of this visual could not be drawn.")).toBeNull();
  frame([], { runId: "turn", text: drawnReply, reasoning: [], toolCalls: [] });
  fireEvent.click(await waitFor(() => getByText(root, "Why")));
  await waitFor(() => expect(root.querySelector("details")!.open).toBe(true));
  frame([reply(drawnReply)]);
  await waitFor(() => expect(root.querySelector(".message.streaming")).toBeNull());
  await waitFor(() => expect(root.querySelector("details")!.open).toBe(true));
});

it.each([
  ["a stopped run with complete parts", 'root = Stack([h, s])\nh = Heading("Seed order")\ns = Stat("Trays", 4', "A part of this visual could not be drawn.", { stopped: true }],
  ["a failed run before the first part", "root = Stack([h", "This visual could not be drawn.", {}],
] as const)("leaves no placeholder after %s", async (_name, source, line, extra) => {
  const text = `Before.\n\n\`\`\`openui-lang\n${source}`;
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true });
  frame([], { runId: "turn", text, reasoning: [], toolCalls: [] });
  frame([reply(text, extra), ...("stopped" in extra ? [] : [{ id: "f_1", role: "failure", timestamp: finished, text: "The run failed." } as FeedItem])]);
  await waitFor(() => getByText(root, line));
  expect(queryByText(root, "Drawing…")).toBeNull();
  expect(getByText(root, "Before.")).toBeTruthy();
});

it("keeps apart the opened state of the same Details in two text parts around a tool call", async () => {
  const part = 'Look.\n\n```openui-lang\nroot = Details([why], "Why")\nwhy = Text("Frost.")\n```';
  const parts: FeedPart[] = [{ type: "text", text: part, timestamp: started }, { type: "tool", call: scan },
    { type: "text", text: part, timestamp: later }];
  const detail: FeedDetail = { id: "m_1", timestamp: finished, text: `${part}\n${part}`, reasoning: [], toolCalls: [scan],
    // The stored reply starts with a thought, so each text moves down one row and mounts again.
    parts: [{ type: "thinking", thinking: "Where to start?" }, ...parts] };
  const { frame } = mount(async () => detail, "simple", false, { drawBlocks: true });
  const opened = () => [...root.querySelectorAll("details.g-details")].map((node) => (node as HTMLDetailsElement).open);
  frame([], { runId: "turn", text: part, reasoning: [], toolCalls: [scan], parts });
  await waitFor(() => expect(opened()).toEqual([false, false]));
  const second = root.querySelectorAll<HTMLElement>("details.g-details summary")[1];
  fireEvent.click(second);
  await waitFor(() => expect(opened()).toEqual([false, true]));
  await new Promise((resolve) => setTimeout(resolve));
  const before = root.querySelectorAll("details.g-details")[1];
  frame([reply(detail.text, { toolCallCount: 1 })]);
  await waitFor(() => expect(root.querySelector(".message.streaming")).toBeNull());
  await waitFor(() => expect(before.isConnected).toBe(false));
  await waitFor(() => expect(opened()).toEqual([false, true]));
});

it("keeps a subagent report as code beside a drawn reply of a private chat", async () => {
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true });
  frame([reply(drawnReply), { id: "r", role: "event", kind: "subagent", run: "run-a", attempt: "1", label: "survey",
    status: "done", text: '```openui-lang\nroot = Heading("From a worker")\n```', timestamp: finished }]);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: /survey/ })));
  await waitFor(() => getByRole(root, "heading", { name: "Seed order" }));
  await waitFor(() => expect(getByText(root, 'root = Heading("From a worker")').closest("pre")).toBeTruthy());
  expect(queryByRole(root, "heading", { name: "From a worker" })).toBeNull();
});

const toggleReply = 'Before.\n\n```openui-lang\nroot = Stack([c, t, d])\n$on = true\nc = Toggle("Trash", $on)\nt = Text($on ? "emptied" : "kept")\nd = Details([why], "Why")\nwhy = Text("Frost.")\n```\n\nAfter.';
const toggle = () => getByRole<HTMLInputElement>(root, "checkbox", { name: "Trash" });

it("turns the controls on only when the caller asks for it", async () => {
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true });
  frame([reply(toggleReply)]);
  await waitFor(() => expect(toggle().disabled).toBe(true));
  expect(toggle().checked).toBe(true);
  fireEvent.click(getByText(root, "Why"));
  await waitFor(() => expect(root.querySelector("details")!.open).toBe(true));
});

it("keeps the values when the run ends, when the detail loads and when a typed message goes", async () => {
  // A later text part follows the block, so the block is complete and works before the run ends.
  const done = { type: "text", text: "Done.", timestamp: finished } as const;
  const parts: FeedPart[] = [{ type: "text", text: toggleReply, timestamp: later }, { type: "tool", call: scan }, done];
  const running = { ...scan, status: "running" as const };
  const detail: FeedDetail = { id: "m_1", timestamp: finished, text: `${toggleReply}\nDone.`, reasoning: [], toolCalls: [scan],
    // The stored reply starts with a thought, so the text moves down one row and mounts again.
    parts: [{ type: "thinking", thinking: "Where to start?" }, ...parts] };
  let load!: () => void;
  const { frame, addPendingSend } = mount(() => new Promise<FeedDetail>((resolve) => { load = () => resolve(detail); }),
    "simple", false, { drawBlocks: true, controls: true });
  frame([], { runId: "turn", text: "Done.", reasoning: [], toolCalls: [running],
    parts: [parts[0]!, { type: "tool", call: running }, done] });
  await waitFor(() => expect(toggle().disabled).toBe(false));
  fireEvent.click(toggle());
  getByText(root, "kept");
  expect(root.querySelector(".message.streaming")).toBeTruthy();
  frame([reply(detail.text, { toolCallCount: 1 })]);
  await waitFor(() => expect(root.querySelector(".message.streaming")).toBeNull());
  expect(toggle().checked).toBe(false);
  getByText(root, "kept");
  await waitFor(() => expect(load).toBeDefined());
  const before = toggle();
  load();
  await waitFor(() => expect(before.isConnected).toBe(false));
  await waitFor(() => expect(toggle().checked).toBe(false));
  getByText(root, "kept");
  addPendingSend("Go on.", "interrupt");
  await waitFor(() => getByText(root, "Go on."));
  expect(toggle().checked).toBe(false);
});

const orderReply = 'Before.\n\n```openui-lang\nroot = Stack([t, send])\n$count = 3\n$gift = false\nt = Slider("Trays", 1, 9, $count)\ng = Toggle("Gift", $gift)\nsend = Button("Order", @ToAssistant("Order " + $count + " trays."))\n```\n\nAfter.';
const orderButton = () => getByRole<HTMLButtonElement>(root, "button", { name: "Order" });
const trays = () => getByRole<HTMLInputElement>(root, "slider", { name: "Trays" });
const slide = (value: string) => fireEvent.input(trays(), { target: { value } });

it("keeps the button off until the reply is complete, and where controls are off", async () => {
  const onAnswer = vi.fn(async () => {});
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: true, onAnswer });
  frame([], { runId: "turn", text: orderReply, reasoning: [], toolCalls: [] });
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("true"));
  fireEvent.click(orderButton());
  expect(onAnswer).not.toHaveBeenCalled();
  frame([reply(orderReply, { stopped: true })]);
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("false"));
});

it("sends the sentence and every variable one time, waits, and keeps the send ID for a retry", async () => {
  let fail!: (error: Error) => void;
  const onAnswer = vi.fn((..._sent: unknown[]) => new Promise<void>((_resolve, reject) => { fail = reject; }));
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: true, onAnswer });
  document.body.appendChild(root);
  frame([reply(orderReply)]);
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("false"));
  slide("5");
  orderButton().focus();
  fireEvent.click(orderButton());
  fireEvent.click(orderButton());
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer.mock.calls[0]!.slice(0, 2)).toEqual([{ to: { message: "m_1" }, values: { $count: 5, $gift: false } }, "Order 5 trays."]);
  expect(orderButton().getAttribute("aria-disabled")).toBe("true");
  expect(trays().disabled).toBe(true);
  expect(document.activeElement).toBe(orderButton());
  fail(new Error("The gateway is busy."));
  await waitFor(() => expect(getByRole(root, "alert").textContent).toBe("The gateway is busy."));
  expect(trays().value).toBe("5");
  fireEvent.click(orderButton());
  expect(queryByRole(root, "alert")).toBeNull();
  expect(onAnswer.mock.calls[1]![2]).toBe(onAnswer.mock.calls[0]![2]);
  fail(new Error(""));
  await waitFor(() => expect(getByRole(root, "alert").textContent).toBe("Could not send the message."));
  slide("6");
  fireEvent.click(orderButton());
  expect(onAnswer.mock.calls[2]![2]).not.toBe(onAnswer.mock.calls[0]![2]);
});

const record = { by: { id: "u_1", name: "Avery" }, at: finished, values: { $count: 7, $gift: false } };
const answeredLine = () => getByRole(root, "button", { name: /You answered/ });

it("folds an answered page to one line, and shows the saved choices with the button and controls off", async () => {
  // Another person answered first: the send gives the saved answer and no focus moves here.
  const onAnswer = vi.fn(async () => {});
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: true, onAnswer });
  document.body.appendChild(root);
  const two = `${orderReply}\n\n\`\`\`openui-lang\nroot = Button("Skip")\n\`\`\`\n\n\`\`\`openui-lang\nroot = Toggle("Notes", $n)\n\`\`\``;
  frame([reply(two)]);
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("false"));
  slide("5");
  frame([reply(two, { answered: record })]);
  await waitFor(() => expect(getAllByRole(root, "button", { name: /You answered/ })).toHaveLength(2));
  expect(queryByRole(root, "button", { name: "Order" })).toBeNull();
  expect(queryByRole(root, "slider")).toBeNull();
  expect(getByRole<HTMLInputElement>(root, "checkbox", { name: "Notes" }).disabled).toBe(false);
  expect(document.activeElement).toBe(document.body);
  getByText(root, "Before.");
  const line = getAllByRole(root, "button", { name: /You answered/ })[0]!;
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(line.textContent).toContain("Show the page");
  fireEvent.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(line.textContent).toContain("Hide the page");
  await waitFor(() => expect(trays().value).toBe("7"));
  expect(trays().disabled).toBe(true);
  expect(orderButton().getAttribute("aria-disabled")).toBe("true");
});

it("puts the focus on the line where the person pressed", async () => {
  let update: () => void = () => {};
  const { frame } = mount(noDetail, "simple", false,
    { drawBlocks: true, controls: true, onAnswer: async () => { update(); } });
  document.body.appendChild(root);
  update = () => frame([reply(orderReply, { answered: record })]);
  frame([reply(orderReply)]);
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("false"));
  fireEvent.click(orderButton());
  await waitFor(() => expect(document.activeElement).toBe(answeredLine()));
});

it("folds a page whose button shows only with the sent choices", async () => {
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: true });
  const hidden = '```openui-lang\nroot = Stack([t, send])\n$gift = false\nt = Toggle("Gift", $gift)\nsend = $gift ? Button("Order") : null\n```';
  frame([reply(hidden, { answered: { ...record, values: { $gift: true } } })]);
  await waitFor(() => expect(answeredLine()).toBeTruthy());
});

it("keeps the button off in a place where the controls are off", async () => {
  const onAnswer = vi.fn(async () => {});
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: false, onAnswer });
  frame([reply(orderReply)]);
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("true"));
  fireEvent.click(orderButton());
  expect(onAnswer).not.toHaveBeenCalled();
});

it("leaves the page open after a typed message, with its values and a button that works", async () => {
  const onAnswer = vi.fn(async () => {});
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: true, onAnswer });
  frame([reply(orderReply)]);
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("false"));
  slide("5");
  frame([reply(orderReply), { id: "u_2", role: "user", timestamp: finished + 1, sender: "Avery", text: "Make it nine." }]);
  await waitFor(() => getByText(root, "Make it nine."));
  expect(trays().value).toBe("5");
  expect(orderButton().getAttribute("aria-disabled")).toBe("false");
  expect(queryByRole(root, "button", { name: /You answered/ })).toBeNull();
});

it("sends the label without an action, and never the hidden data of the action", async () => {
  const onAnswer = vi.fn(async (..._sent: unknown[]) => {});
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: true, onAnswer });
  const button = (name: string) => getByRole<HTMLButtonElement>(root, "button", { name });
  frame([reply('```openui-lang\nroot = Stack([a, b])\na = Button("Yes")\nb = Button("Order", @ToAssistant("Order kale.", "hidden note"))\n```')]);
  await waitFor(() => expect(button("Yes").getAttribute("aria-disabled")).toBe("false"));
  fireEvent.click(button("Yes"));
  await waitFor(() => expect(button("Order").getAttribute("aria-disabled")).toBe("false"));
  fireEvent.click(button("Order"));
  expect(onAnswer.mock.calls.map((call) => call[1])).toEqual(["Yes", "Order kale."]);
});

it("keeps the button of an earlier text part off while the reply still runs", async () => {
  const { frame } = mount(noDetail, "simple", false, { drawBlocks: true, controls: true, onAnswer: async () => {} });
  const call = { id: "t1", name: "bash", label: "Count trays", status: "running" as const, startedAt: finished, isError: false };
  frame([], { runId: "turn", text: "", reasoning: [], toolCalls: [call],
    parts: [{ type: "text", text: orderReply, timestamp: finished }, { type: "tool", call }, { type: "text", text: "Done.", timestamp: later }] });
  await waitFor(() => expect(orderButton().getAttribute("aria-disabled")).toBe("true"));
  expect(trays().disabled).toBe(false);
});

const drawn = 'The pruning is done.\n\n```openui-lang\nroot = Stack([steps])\nsteps = Timeline([{title: "Prune the quince", state: "done"}])\n```';
const blobText = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});

it.each([["a chat", false], ["a room", true]])("copies a drawn reply in %s as readable text, with a write that starts in the click", async (_name, room) => {
  const write = vi.fn<(items: ClipboardItem[]) => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal("ClipboardItem", class {
    constructor(public data: Record<string, Promise<Blob>>) {}
  });
  vi.stubGlobal("navigator", { ...navigator, clipboard: { write } });
  mount(async () => { throw new Error("no detail"); }, "simple", room)
    .frame([{ id: "m_1", role: "assistant", timestamp: started, text: drawn, toolCallCount: 0 }]);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Copy reply" })));
  // Safari refuses a write that starts after a wait.
  expect(write).toHaveBeenCalledOnce();
  const item = write.mock.calls[0][0][0] as unknown as { data: Record<string, Promise<Blob>> };
  expect(await blobText(await item.data["text/plain"])).toBe("The pruning is done.\n\n1. Prune the quince (done)");
  const html = await blobText(await item.data["text/html"]);
  expect(html).toContain("<li><strong>Prune the quince</strong> (done)</li>");
  expect(html).not.toContain("openui");
});

it.each([
  ["rich clipboard APIs are absent", undefined],
  ["the rich write is refused", class { constructor(public data: Record<string, Promise<Blob>>) {} }],
])("copies the readable text of a drawn reply when %s", async (_name, item) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("ClipboardItem", item);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText, write: vi.fn().mockRejectedValue(new Error("blocked")) } });
  mount(async () => { throw new Error("no detail"); }, "simple")
    .frame([{ id: "m_1", role: "assistant", timestamp: started, text: drawn, toolCallCount: 0 }]);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Copy reply" })));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("The pruning is done.\n\n1. Prune the quince (done)"), { timeout: 4_000 });
});

it.each([
  ["an agent reply that only names the language", "assistant", "Copy reply", "Use the openui-lang language.", "Use the openui-lang language."],
  ["a message of a person with a fence", "user", "Copy message", drawn, 'The pruning is done.\n\nroot = Stack([steps])\nsteps = Timeline([{title: "Prune the quince", state: "done"}])\n'],
] as const)("copies %s as before, without a wait", async (_name, role, label, text, plain) => {
  const write = vi.fn<(items: ClipboardItem[]) => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal("ClipboardItem", class {
    constructor(public data: Record<string, Blob>) {}
  });
  vi.stubGlobal("navigator", { ...navigator, clipboard: { write } });
  mount(async () => { throw new Error("no detail"); }, "simple", false, { showUserActions: true })
    .frame([role === "user" ? sent(text, []) : { id: "m_1", role, timestamp: started, text, toolCallCount: 0 }]);
  fireEvent.click(await waitFor(() => getByRole(root, "button", { name: label })));
  const item = write.mock.calls[0][0][0] as unknown as { data: Record<string, Blob> };
  expect(item.data["text/plain"]).toBeInstanceOf(Blob);
  expect(await blobText(item.data["text/plain"])).toBe(plain);
});

// ALG-1308: seams from the issue "Testing Decisions".
it.each([
  { case: "the agent chat", caps: { desktopSetup: true }, props: { providersLink: true }, href: "/settings/providers" },
  { case: "a multi-user superadmin", caps: { desktopSetup: true, multiUser: true, user: { id: "u", role: "superadmin" } as never }, props: { providersLink: true }, href: undefined },
  { case: "no desktop setup", caps: {}, props: { providersLink: true }, href: undefined },
  { case: "a room, a run or a linked agent", caps: { desktopSetup: true }, props: {}, href: undefined },
])("shows a failed login in its row, with the way to Providers only where it helps: $case", ({ caps, props, href }) => {
  setCapabilitiesForTests(caps);
  try {
    const chat = mount(async () => ({ toolCalls: [] }) as never, "simple", false, props);
    const text = "Mage can’t use your Claude subscription. Sign in again, or pick another model.";
    chat.frame([
      { id: "f1", role: "failure", kind: "generic", page: "providers", text, timestamp: started },
      { id: "f2", role: "failure", kind: "generic", text: "Something went wrong, please try again.", timestamp: later },
    ]);
    const [login, other] = getAllByRole(root, "status");
    expect(login!.textContent).toBe(text + (href ? "Open Providers" : ""));
    expect(login!.classList.contains("login-failure")).toBe(true);
    expect(queryByRole(login!, "link", { name: "Open Providers" })?.getAttribute("href")).toBe(href);
    expect(other!.classList.contains("login-failure")).toBe(false);
    expect(queryByRole(other!, "link")).toBeNull();
  } finally {
    resetCapabilitiesForTests();
  }
});

// ALG-1308 multi-user addition: superadmin, admin and member (Pom's comment on the issue).
const subscription = "Mage can’t use your ChatGPT subscription. Sign in again, or pick another model.";
const savedKey = "Mage credential is not available. Sign in again or pick another source.";
const askSubscription = "Mage can’t use its ChatGPT subscription. Ask a superadmin to sign in again, or pick another model.";
const askKey = "Mage can’t use its model login. Ask a superadmin to fix it, or pick another model.";
it.each([
  { role: "superadmin", texts: [subscription, savedKey, subscription] },
  { role: "admin", texts: [askSubscription, askKey, askKey] },
  { role: "user", texts: [askSubscription, askKey, askKey] },
])("tells a multi-user $role who can fix a failed login", ({ role, texts }) => {
  setCapabilitiesForTests({ desktopSetup: true, multiUser: true, user: { id: "u", role } as never });
  try {
    const chat = mount(async () => ({ toolCalls: [] }) as never, "simple", false, { providersLink: true });
    chat.frame([
      { id: "f1", role: "failure", kind: "generic", page: "providers", subscription: true, text: subscription, timestamp: started },
      { id: "f2", role: "failure", kind: "generic", page: "providers", text: savedKey, timestamp: later },
      // ChatGPT with nothing saved: the same stored text as a sign-in, but no saved subscription.
      { id: "f3", role: "failure", kind: "generic", page: "providers", text: subscription, timestamp: later },
    ]);
    expect(getAllByRole(root, "status").map((row) => row.textContent)).toEqual(texts);
  } finally {
    resetCapabilitiesForTests();
  }
});
