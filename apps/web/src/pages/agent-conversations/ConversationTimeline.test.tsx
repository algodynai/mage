// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import type { AgentConversationDetail, AgentConversationRow, AgentConversationTimeline } from "@mage/shared/types";
import { ConversationPage } from "./ConversationPage";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetLocalProfileForTests } from "../../api/local-profile";

vi.mock("../../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));

const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();
const START = NOW - 1_100_000;
const at = (ago: number) => NOW - ago * 1000;
const row = (patch: Partial<AgentConversationRow> & Pick<AgentConversationRow, "id" | "agentId" | "name">): AgentConversationRow => ({
  conversationId: "c1", parentRunId: null, callerAgentId: "iris", callerName: "Iris", toolCallId: patch.id,
  origin: { kind: "chat", agentId: "iris", conversation: "main", request: "Get Rooms ready" },
  task: "Clear the blockers", status: "working", waits: [], startedAt: at(900), hop: 1, ...patch,
});
const timeline = (patch: Partial<AgentConversationTimeline> = {}): AgentConversationTimeline => ({
  now: NOW,
  bars: {
    first: [{ kind: "work", startedAt: START, endedAt: at(1000), label: "Briefing Pom" },
      { kind: "wait", startedAt: at(1000), chatFree: true, runs: [{ runId: "pom1", name: "Pom" }] }],
    pom1: [{ kind: "work", startedAt: at(1062), endedAt: at(900), label: "Listing open Rooms issues" },
      { kind: "wait", startedAt: at(900), runs: [{ runId: "lode1", name: "Lode" }] }],
    lode1: [{ kind: "work", startedAt: at(900), label: "Running the durable tests…" }],
  },
  ...patch,
});
const detail = (patch: Partial<AgentConversationDetail> = {}): AgentConversationDetail => ({
  id: "c1", title: "Get Rooms ready to launch", request: "Get Rooms ready", startedAt: START, hopLimit: 3,
  origin: { agentId: "iris", name: "Iris", place: "Main", conversation: "main", surface: "web" },
  user: { name: "Thinh Dinh" },
  first: row({ id: "first", agentId: "iris", name: "Iris", status: "waiting", startedAt: START, hop: 0,
    waitingFor: [{ runId: "pom1", agentId: "pom", name: "Pom" }] }),
  runs: [
    row({ id: "pom1", agentId: "pom", name: "Pom", status: "waiting", startedAt: at(1062), waitingFor: [{ runId: "lode1", agentId: "lode", name: "Lode" }] }),
    row({ id: "lode1", parentRunId: "pom1", agentId: "lode", name: "Lode", callerAgentId: "pom", callerName: "Pom" }),
  ],
  ...patch,
});
const finished = (patch: Partial<AgentConversationDetail> = {}, status: "done" | "stopped" = "done"): AgentConversationDetail => {
  const base = detail();
  return detail({ endedAt: at(4),
    first: { ...base.first, status, endedAt: at(4), waitingFor: undefined, ...(status === "done" ? { replyPreview: "Ready." } : {}) },
    runs: [{ ...base.runs[0]!, status, endedAt: at(38), waitingFor: undefined }],
    timeline: timeline({ bars: { first: [{ kind: "work", startedAt: START, endedAt: at(4), label: "Writing the plan" }],
      pom1: [{ kind: "work", startedAt: at(1062), endedAt: at(38), label: "Listing open Rooms issues" }] } }),
    ...patch });
};

let conversation: AgentConversationDetail | number;
let requests: string[];
let width: number;
let container: HTMLDivElement;
let dispose: (() => void) | undefined;
let sockets: FakeSocket[];
let stored: Map<string, string>;

class FakeSocket {
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { sockets.push(this); queueMicrotask(() => this.onopen?.()); }
  send() {}
  close() {}
}
const changed = () => {
  for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ type: "agent_run_changed", runId: "x", status: "done" }) });
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  conversation = detail({ timeline: timeline() });
  requests = [];
  sockets = [];
  width = 1200;
  stored = new Map();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), location.origin);
    if (url.pathname === "/api/me/profile") {
      return Response.json({ name: "Thinh Dinh", email: null, photoUrl: "data:image/png;base64,bG9jYWw=", gravatarUrl: null });
    }
    if (url.pathname === "/api/agent-conversations/c1") {
      requests.push(url.search);
      if (typeof conversation === "number") return Response.json({}, { status: conversation });
      return Response.json(url.search === "?view=timeline" ? conversation : { ...conversation, timeline: undefined });
    }
    if (typeof conversation === "number") return Response.json({}, { status: 404 });
    const id = url.pathname.split("/").at(-1);
    const found = id === "first" ? conversation.first : conversation.runs.find((run) => run.id === id);
    return found ? Response.json({ ...found, steps: { items: [], live: null }, children: [] }) : Response.json({}, { status: 404 });
  }));
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  resetCapabilitiesForTests();
  resetLocalProfileForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(url = "/agent-conversations/c1") {
  history.replaceState({}, "", "/agent-conversations");
  history.pushState({}, "", url);
  dispose = render(() => <Router><Route path="/agent-conversations/:id" component={ConversationPage} />
    <Route path="/agent-conversations" component={() => <p>List page</p>} /></Router>, container);
}
const stored_timeline = () => stored.set("mage:conversation-view", "timeline");
const lane = (id: string) => container.querySelector<HTMLButtonElement>(`.timeline button[data-row="${id}"]`)!;
const lanes = () => waitFor(() => expect(lane("pom1")).toBeTruthy());
const radio = (name: string) => getByRole(container, "radio", { name });
const run = () => [...container.querySelectorAll("section.agent-run")].map((element) => element.getAttribute("aria-label"));
const words = (id: string) => [...lane(id).querySelectorAll(".timeline-words")].map((element) => element.textContent);
const person = () => container.querySelector<HTMLElement>(".timeline-person")!;
const dots = () => [...person().querySelectorAll(".timeline-dot")].map((element) => element.textContent);

describe("conversation timeline", () => {
  it("shows the local photo of a single user in the You row, the header and the request row", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { agentConversations: true } });
    stored_timeline();
    mount();
    await lanes();
    await waitFor(() => expect(person().querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,bG9jYWw="));
    fireEvent.click(radio("Outline"));
    await waitFor(() => expect(container.querySelectorAll('img[src="data:image/png;base64,bG9jYWw="]')).toHaveLength(2));
  });

  it("starts as Outline, changes to Timeline, keeps selection, detail and focus, and remembers the choice", async () => {
    mount("/agent-conversations/c1?run=pom1");
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    expect(radio("Outline").getAttribute("aria-checked")).toBe("true");
    expect(requests).toEqual([""]);
    fireEvent.click(radio("Timeline"));
    await lanes();
    expect(requests).toContain("?view=timeline");
    expect(document.activeElement).toBe(radio("Timeline"));
    expect(lane("pom1").getAttribute("aria-current")).toBe("true");
    expect(location.search).toBe("?run=pom1");
    expect(run()).toEqual(["Pom’s run"]);
    dispose!();
    mount();
    await lanes();
    expect(radio("Timeline").getAttribute("aria-checked")).toBe("true");
  });

  it("shows the Outline without a switch in a narrow column, and does not ask for the timeline", async () => {
    stored_timeline();
    width = 390;
    mount();
    await waitFor(() => expect(container.querySelector(".conversation-outline")).toBeTruthy());
    expect(queryByRole(container, "radiogroup")).toBeNull();
    expect(requests).toEqual([""]);
    expect(stored.get("mage:conversation-view")).toBe("timeline");
    width = 1200;
    window.dispatchEvent(new Event("resize"));
    await lanes();
  });

  it("is a nested list with agent, status, duration and bar words for each lane", async () => {
    stored_timeline();
    mount();
    await lanes();
    const list = getByRole(container, "list", { name: "Runs" });
    expect(list.querySelector('li > button[data-row="pom1"] ~ ul button[data-row="lode1"]')).toBeTruthy();
    expect(lane("lode1").getAttribute("aria-label")).toBe("Lode, Working, 15:00");
    expect(lane("pom1").getAttribute("aria-label")).toBe("Pom, Waiting for Lode, 17:42");
    const description = document.getElementById(lane("pom1").getAttribute("aria-describedby")!)!;
    expect(description.textContent).toBe("Listing open Rooms issues, 2:42. Waiting for Lode, 15:00.");
    expect(words("lode1")).toEqual(["Running the durable tests…"]);
    expect(words("first")).toEqual(["Briefing Pom", "Waiting for Pom. The turn is over, so the chat is free."]);
    expect(person().textContent).toContain("You asked Iris.");
    expect(dots()).toEqual(["asks Iris"]);
    expect(person().textContent).toContain("Nothing from the agents reaches you while it runs");
  });

  it("opens the run detail from a lane and gives the focus back", async () => {
    stored_timeline();
    mount();
    await lanes();
    fireEvent.click(lane("pom1"));
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    expect(location.search).toBe("?run=pom1");
    fireEvent.keyDown(container.querySelector("section.agent-run")!, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(lane("pom1")));
  });

  it("adds a run and counts the seconds without building the lanes again", async () => {
    stored_timeline();
    mount();
    await lanes();
    const pom = lane("pom1"), bar = pom.querySelector(".timeline-bar")!;
    pom.focus();
    const base = detail();
    const next = timeline();
    conversation = detail({ runs: [...base.runs, row({ id: "connie1", agentId: "connie", name: "Connie", startedAt: at(10) })],
      timeline: { ...next, bars: { ...next.bars, connie1: [{ kind: "work", startedAt: at(10) }] } } });
    changed();
    await waitFor(() => expect(lane("connie1")).toBeTruthy());
    await vi.advanceTimersByTimeAsync(2000);
    await waitFor(() => expect(lane("lode1").getAttribute("aria-label")).toMatch(/15:0[2-9]/));
    expect(lane("pom1")).toBe(pom);
    expect(pom.querySelector(".timeline-bar")).toBe(bar);
    expect(document.activeElement).toBe(pom);
  });

  it("counts time from the clock of the gateway", async () => {
    stored_timeline();
    conversation = detail({ timeline: timeline({ now: NOW + 60_000 }) });
    mount();
    await lanes();
    expect(lane("lode1").getAttribute("aria-label")).toBe("Lode, Working, 16:00");
  });

  it("ends a finished timeline at the last report, which does not move", async () => {
    stored_timeline();
    conversation = finished();
    mount();
    await lanes();
    expect(dots()).toEqual(["asks Iris", "gets the result"]);
    expect(person().textContent).toContain("You asked Iris. The result came after 18:16.");
    expect(person().textContent).toContain("Nothing reached you until the report");
    expect(container.querySelector(".timeline-now")).toBeNull();
    expect(container.textContent).toContain("Iris reports back");
    const left = () => person().querySelectorAll<HTMLElement>(".timeline-dot")[1]!.style.left;
    const before = left();
    await vi.advanceTimersByTimeAsync(5000);
    expect(left()).toBe(before);
    expect(lane("pom1").getAttribute("aria-label")).toBe("Pom, Done in 17:04");
  });

  it("gives a stopped conversation no last dot, no last arrow and a stop glyph", async () => {
    stored_timeline();
    conversation = finished({}, "stopped");
    mount();
    await lanes();
    expect(dots()).toEqual(["asks Iris"]);
    expect(person().textContent).toContain("Nothing reached you");
    expect(container.textContent).not.toContain("reports back");
    expect(lane("pom1").querySelector(".lucide-circle-stop")).toBeTruthy();
    expect(lane("pom1").getAttribute("aria-label")).toBe("Pom, Stopped, 17:04");
  });

  it("gives a duration for a first agent whose chat cannot be read", async () => {
    const base = finished();
    conversation = { ...base, first: { ...base.first, endedAt: undefined },
      timeline: timeline({ bars: { first: [{ kind: "unknown", startedAt: START, endedAt: at(4) }], pom1: [] } }) };
    stored_timeline();
    mount();
    await waitFor(() => expect(container.querySelector('[data-row="first"]')?.getAttribute("aria-label")).toBe("Iris, Done in 18:16"));
  });

  it("says Not recorded in the tooltip of an unknown bar, and asks for the OK of the user", async () => {
    stored_timeline();
    const base = detail();
    conversation = detail({ runs: [{ ...base.runs[0]!, needsOk: true }, base.runs[1]!],
      timeline: timeline({ bars: { pom1: [{ kind: "wait", startedAt: at(900) }], lode1: [{ kind: "unknown", startedAt: at(900) }] } }) });
    mount();
    await lanes();
    expect(words("pom1")).toEqual(["Waiting for your OK"]);
    expect(words("lode1")).toEqual([]);
    fireEvent.pointerOver(lane("lode1").querySelector(".timeline-bar")!);
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')!.textContent).toContain("Not recorded"));
  });

  it.each([
    ["job", { run: "job:brief:1", name: "Morning brief", kind: "job" as const, schedule: { cron: "15 10 * * 1-5", tz: "UTC" } }, "Schedule"],
    ["webhook", { run: "webhook:d:1", name: "d", kind: "webhook" as const }, "Webhook"],
  ])("shows the lane of a %s in place of the person", async (_kind, source, name) => {
    stored_timeline();
    conversation = detail({ origin: { agentId: "iris", name: "Iris", conversation: source.run, source }, timeline: timeline() });
    mount();
    await lanes();
    expect(person().querySelector("b")!.textContent).toBe(name);
    expect(dots()[0]).toMatch(/^starts at /);
  });

  it.each([
    ["the viewer", true, "You", "You asked Iris."],
    ["another member", undefined, "Nina", "Nina asked Iris."],
  ])("shows the member who started a room conversation in the first lane, as %s", async (_who, viewer, name, text) => {
    stored_timeline();
    const base = finished();
    conversation = { ...base, user: { name: "Nina Okafor" }, origin: { ...base.origin,
      room: { id: "r1", name: "Launch review" }, user: { name: "Nina Okafor", ...(viewer && { viewer }) } } };
    mount();
    await lanes();
    expect(person().querySelector("b")!.textContent).toBe(name);
    expect(dots()).toEqual(["asks Iris"]);
    expect(person().querySelector(".timeline-person-text")!.textContent).toBe(text);
    expect(person().textContent).not.toContain("Nothing");
  });

  it("says on the line of a live room conversation that nothing reaches the member yet", async () => {
    stored_timeline();
    const base = detail({ timeline: timeline() });
    conversation = { ...base, origin: { ...base.origin, room: { id: "r1", name: "Launch review" }, user: { name: "Nina Okafor" } } };
    mount();
    await lanes();
    expect(person().textContent).toContain("Nothing from the agents reaches you while it runs");
  });

  it("claims no end and writes nothing on the line for a conversation of a linked gateway", async () => {
    stored_timeline();
    const base = finished();
    conversation = { ...base, origin: { ...base.origin, gateway: "Mac-Studio" } };
    mount();
    await lanes();
    expect(person().querySelector("b")!.textContent).toBe("You");
    expect(dots()).toEqual(["asks Iris"]);
    expect(person().textContent).not.toContain("Nothing");
  });

  it("shows Loading until the timeline is here, then an error with Retry", async () => {
    mount();
    await waitFor(() => expect(container.querySelector(".conversation-outline")).toBeTruthy());
    conversation = 500;
    fireEvent.click(radio("Timeline"));
    expect(container.querySelector(".timeline")!.textContent).toContain("Loading…");
    await waitFor(() => expect(container.textContent).toContain("Couldn’t load the timeline."));
    conversation = detail({ timeline: timeline() });
    fireEvent.click(getByRole(container, "button", { name: "Retry" }));
    await lanes();
  });

  it("shows the offline time of a run on a linked gateway, as text and without the timer", async () => {
    stored_timeline();
    const base = detail();
    const bars = timeline({ bars: { ...timeline().bars,
      pom1: [{ kind: "work", startedAt: at(1062), endedAt: at(250) }, { kind: "offline", startedAt: at(250) }] } });
    conversation = detail({ timeline: bars,
      runs: [{ ...base.runs[0]!, status: "working", waitingFor: undefined, gateway: "Mac-Studio", offlineSince: at(250) }, base.runs[1]!] });
    mount();
    await lanes();
    expect(lane("pom1").getAttribute("aria-label")).toBe("Pom, Mac-Studio is offline");
    expect(document.getElementById(lane("pom1").getAttribute("aria-describedby")!)!.textContent).toBe("Mac-Studio is offline for 4:10.");
    expect(words("pom1")).toEqual(["Mac-Studio is offline"]);
    const bar = lane("pom1").querySelectorAll(".timeline-bar")[1]!;
    expect(bar.querySelector(".lucide-wifi-off")).toBeTruthy();
    expect(bar.hasAttribute("data-now")).toBe(false);
  });

  it("says that the gateway was offline after the end of the offline time", async () => {
    stored_timeline();
    const base = finished();
    conversation = { ...base, runs: [{ ...base.runs[0]!, gateway: "Mac-Studio" }],
      timeline: timeline({ bars: { first: base.timeline!.bars.first!,
        pom1: [{ kind: "offline", startedAt: at(400), endedAt: at(150) }, { kind: "work", startedAt: at(150), endedAt: at(38) }] } }) };
    mount();
    await lanes();
    expect(words("pom1")).toEqual(["Mac-Studio was offline"]);
    expect(document.getElementById(lane("pom1").getAttribute("aria-describedby")!)!.textContent).toBe("Mac-Studio was offline for 4:10.");
  });
});
