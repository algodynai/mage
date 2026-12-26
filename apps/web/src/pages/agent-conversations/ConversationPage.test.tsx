// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getByRole, getByText, queryByRole, queryByText, waitFor } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import type { AgentConversationDetail, AgentConversationRow } from "@mage/shared/types";
import { ConversationPage } from "./ConversationPage";

vi.mock("../../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));

const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();
const row = (patch: Partial<AgentConversationRow> & Pick<AgentConversationRow, "id" | "agentId" | "name">): AgentConversationRow => ({
  conversationId: "c1", parentRunId: null, callerAgentId: "iris", callerName: "Iris", toolCallId: patch.id,
  origin: { kind: "chat", agentId: "iris", conversation: "main", request: "Get Rooms ready" },
  task: "Clear the blockers", status: "working", waits: [], startedAt: NOW - 120_000, hop: 1, ...patch,
});
const detail = (patch: Partial<AgentConversationDetail> = {}): AgentConversationDetail => ({
  id: "c1", title: "Get Rooms ready to launch", request: "Get Rooms ready to launch this week", startedAt: NOW - 1_104_000, hopLimit: 3,
  origin: { agentId: "iris", name: "Iris", place: "Main", conversation: "main", surface: "web" },
  user: { name: "Thinh Dinh" },
  first: row({ id: "first", agentId: "iris", name: "Iris", callerName: "Thinh Dinh", task: "Get Rooms ready", status: "waiting",
    waitingFor: [{ runId: "pom1", agentId: "pom", name: "Pom" }], hop: 0 }),
  runs: [
    row({ id: "pom1", agentId: "pom", name: "Pom", status: "waiting", waitingFor: [{ runId: "lode1", agentId: "lode", name: "Lode" }] }),
    row({ id: "lode1", parentRunId: "pom1", agentId: "lode", name: "Lode", callerAgentId: "pom", callerName: "Pom", task: "Fix ALG-898", hop: 3 }),
  ],
  ...patch,
});

let conversation: AgentConversationDetail | number;
let stopStatus: number;
let stops: number;
let sockets: FakeSocket[];
let width: number;
let container: HTMLDivElement;
let dispose: (() => void) | undefined;

class FakeSocket {
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { sockets.push(this); queueMicrotask(() => this.onopen?.()); }
  sent: { type: string; approvalId?: string; approve?: boolean }[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() {}
}
const emit = (event: object) => { for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify(event) }); };
const ask = (approvalId: string, parentRunId: string) => ({ type: "device_approval_request", approvalId, chat: "session:main", agentId: "iris",
  ask: { asking: { id: "pom@studio", name: "Pom" }, asked: { id: "lode", name: "Lode" }, message: `Run ${approvalId}`,
    runId: "r", parentRunId, requestedAt: NOW, endsAt: NOW + 60_000, connected: true } });
const changed = () => {
  for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ type: "agent_run_changed", runId: "x", status: "done" }) });
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  conversation = detail();
  stopStatus = 200;
  stops = 0;
  sockets = [];
  width = 1200;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = decodeURIComponent(new URL(String(input), location.origin).pathname);
    if (path === "/api/agent-conversations/c1") {
      return typeof conversation === "number" ? Response.json({}, { status: conversation }) : Response.json(conversation);
    }
    if (path === "/api/agent-conversations/c1/stop" && init?.method === "POST") {
      stops++;
      return Response.json({ status: "stopped" }, { status: stopStatus });
    }
    if (typeof conversation === "number") return Response.json({}, { status: 404 });
    const first = path === "/api/agent-conversations/c1/first";
    // A run on a linked gateway has no agent route here: only its conversation reads it.
    const id = path.match(/(?:agent-runs|conversations\/c1\/runs)\/([^/]+)$/)?.[1];
    const found = first ? conversation.first : conversation.runs.find((run) => run.id === id);
    return found ? Response.json({ ...found, hopLimit: first ? undefined : 3, steps: { items: [], live: null },
      children: first ? conversation.runs.filter((run) => run.parentRunId === null) : [] })
      : Response.json({}, { status: 404 });
  }));
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(url = "/agent-conversations/c1") {
  history.replaceState({}, "", "/agent-conversations");
  history.pushState({}, "", url);
  dispose = render(() => <Router><Route path="/agent-conversations" component={() => <p>List page</p>} />
    <Route path="/agent-conversations/:id" component={ConversationPage} /></Router>, container);
}
const text = () => container.textContent!.replace(/\s+/g, " ");
const rowButton = (id: string) => container.querySelector<HTMLButtonElement>(`button[data-row="${id}"]`)!;
const loaded = () => waitFor(() => getByRole(container, "heading", { name: "Get Rooms ready to launch" }));
const run = () => [...container.querySelectorAll("section.agent-run")].map((element) => element.getAttribute("aria-label"));

describe("conversation page", () => {
  it("shows the header, the summary and a nested list, and selects the first working run", async () => {
    mount();
    await loaded();
    expect(text()).toContain("Thinh Dinh via web·Iris · Main·started");
    expect(text()).toContain("18:24 so far · 3 agents · 1 working · you hear back once, from Iris");
    expect(text()).toContain("Pom and Lode used all 3 hops between them");
    expect(text()).toContain("Last hop");
    const pomItem = rowButton("pom1").closest("li")!;
    expect(pomItem.querySelector(":scope > ul > li > button")).toBe(rowButton("lode1"));
    await waitFor(() => expect(location.search).toBe("?run=lode1"));
    expect(rowButton("lode1").getAttribute("aria-current")).toBe("true");
    await waitFor(() => expect(run()).toEqual(["Lode’s run"]));
  });

  it("selects the run that needs the OK, else the first agent", async () => {
    const base = detail();
    const working = row({ id: "connie1", agentId: "connie", name: "Connie" });
    conversation = detail({ runs: [working, base.runs[0]!, { ...base.runs[1]!, needsOk: true }] });
    mount();
    await loaded();
    expect([...container.querySelectorAll<HTMLElement>("button[data-row]")].map((button) => button.dataset.row))
      .toEqual(["first", "connie1", "pom1", "lode1"]);
    await waitFor(() => expect(location.search).toBe("?run=lode1"));
    dispose!();
    conversation = detail({ runs: [{ ...base.runs[0]!, status: "done" }] });
    mount();
    await waitFor(() => expect(location.search).toBe("?run=first"));
  });

  it("only highlights on a phone, opens a sheet on a tap, and Back closes it", async () => {
    width = 390;
    mount();
    await loaded();
    expect(rowButton("lode1").getAttribute("aria-current")).toBe("true");
    expect(location.search).toBe("");
    expect(run()).toEqual([]);
    fireEvent.click(rowButton("pom1"));
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    expect(location.search).toBe("?run=pom1");
    history.back();
    await waitFor(() => expect(run()).toEqual([]));
  });

  it("keeps Tab inside the sheet in both directions", async () => {
    width = 390;
    mount();
    await loaded();
    fireEvent.click(rowButton("pom1"));
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    const controls = container.querySelectorAll<HTMLElement>(".run-sheet button:not([disabled]), .run-sheet a[href]");
    const first = controls[0]!, last = controls[controls.length - 1]!;
    // A cancelled Tab is the only way to keep the browser from moving the focus out of the sheet.
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
    // A closed disclosure at the end: its summary is the last stop, not the content inside.
    const closed = document.createElement("details");
    closed.innerHTML = "<summary>Steps</summary><button>Inside</button>";
    container.querySelector(".run-sheet")!.append(closed);
    const summary = closed.querySelector("summary")!;
    summary.focus();
    expect(fireEvent.keyDown(summary, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it("closes the detail with Escape, removes run and focuses the row", async () => {
    mount("/agent-conversations/c1?run=pom1");
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    fireEvent.keyDown(container.querySelector("section.agent-run")!, { key: "Escape" });
    await waitFor(() => expect(run()).toEqual([]));
    expect(location.search).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(rowButton("pom1")));
  });

  it("adds a new run in place and keeps selection, focus and scroll", async () => {
    mount("/agent-conversations/c1?run=pom1");
    await loaded();
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    const pane = () => container.querySelector<HTMLElement>(".agent-run-body")!;
    await waitFor(() => expect(pane().textContent).toContain("Clear the blockers"));
    pane().scrollTop = 70;
    fireEvent.scroll(pane());
    const pom = rowButton("pom1");
    pom.focus();
    const column = container.querySelector<HTMLElement>(".conversation-column")!;
    column.scrollTop = 40;
    const base = detail();
    conversation = detail({ runs: [{ ...base.runs[0]!, task: "Clear the last blocker" }, base.runs[1]!,
      row({ id: "connie1", agentId: "connie", name: "Connie" })] });
    changed();
    await waitFor(() => expect(rowButton("connie1")).toBeTruthy());
    // The detail reads the run again after the event. The scroll position must stay after that read too.
    await waitFor(() => expect(pane().textContent).toContain("Clear the last blocker"));
    expect(rowButton("pom1")).toBe(pom);
    expect(document.activeElement).toBe(pom);
    expect(column.scrollTop).toBe(40);
    expect(pane().scrollTop).toBe(70);
    expect(location.search).toBe("?run=pom1");
  });

  it("confirms a stop and keeps the dialog on an error", async () => {
    stopStatus = 500;
    mount();
    await loaded();
    fireEvent.click(getByRole(container, "button", { name: "Stop conversation" }));
    const dialog = getByRole(container, "alertdialog");
    getByText(dialog, "1 agent is working. All runs stop now, and Iris gets no report.");
    getByRole(dialog, "button", { name: "Keep running" });
    fireEvent.click(getByRole(dialog, "button", { name: "Stop conversation" }));
    await waitFor(() => getByText(container, "Couldn’t stop this conversation. Try again."));
    stopStatus = 200;
    fireEvent.click(getByRole(getByRole(container, "alertdialog"), "button", { name: "Stop conversation" }));
    await waitFor(() => expect(queryByRole(container, "alertdialog")).toBeNull());
    expect(stops).toBe(2);
  });

  it("shows the ended states and no Stop button", async () => {
    const base = detail();
    const done = { ...base.first, status: "done" as const, waitingFor: undefined, replyPreview: "All set." };
    conversation = detail({ endedAt: base.startedAt + 480_000, first: done, runs: [
      { ...base.runs[0]!, status: "failed", error: "Login expired." },
      { ...base.runs[1]!, hop: 1, status: "stopped", stoppedBy: "Thinh" },
    ] });
    mount();
    await loaded();
    expect(text()).toContain("Ended in 8:00 · 3 agents · 3 runs · 1 failed · 1 report to you");
    expect(text()).toContain("Login expired.");
    expect(text()).toContain("Stopped by Thinh");
    expect(queryByRole(container, "button", { name: "Stop conversation" })).toBeNull();
  });

  it("leaves out place, report and Stop for a conversation of a linked gateway", async () => {
    const base = detail();
    conversation = detail({ user: undefined, request: "", origin: { ...base.origin, gateway: "Mac-Studio" } });
    mount();
    await loaded();
    expect(text()).toContain("You·started");
    expect(text()).toContain("only see agents you can use.");
    expect(queryByText(container, /via web/)).toBeNull();
    expect(text()).not.toContain("you hear back");
    expect(queryByRole(container, "button", { name: "Stop conversation" })).toBeNull();
  });

  it("replaces everything with the not available state on a 404", async () => {
    mount();
    await loaded();
    conversation = 404;
    changed();
    await waitFor(() => getByText(container, "This conversation isn’t available"));
    expect(text()).not.toContain("Get Rooms");
    getByText(container, "It doesn’t exist, or you can’t see it.");
  });

  it("shows Loading, then an error with Retry", async () => {
    conversation = 500;
    mount();
    getByText(container, "Loading…");
    await waitFor(() => getByText(container, "Couldn’t load this conversation."));
    conversation = detail();
    fireEvent.click(getByRole(container, "button", { name: "Retry" }));
    await loaded();
  });
});

describe("approval card", () => {
  const waiting = () => {
    const base = detail();
    return detail({ runs: [{ ...base.runs[0]!, needsOk: true }] });
  };

  it("shows the card of the run that asks, answers it, and shows no request of another conversation", async () => {
    conversation = waiting();
    mount();
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    await waitFor(() => expect(sockets.length).toBeGreaterThan(1));
    await Promise.resolve();
    emit(ask("mine", "pom1"));
    emit(ask("other", "elsewhere"));
    const card = await waitFor(() => getByRole(container, "group", { name: "Pom wants to ask Lode on this Mac" }));
    expect(card.textContent).toContain("Run mine");
    expect(text()).not.toContain("Run other");
    fireEvent.click(getByRole(card, "button", { name: "Allow" }));
    expect(sockets.flatMap((socket) => socket.sent)).toContainEqual({ type: "device_approval_answer", approvalId: "mine", approve: true });
    expect((getByRole(card, "button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(true);
    for (const socket of sockets) socket.onclose?.();
    await waitFor(() => expect(card.textContent).toContain("The connection is lost."));
  });

  it("opens a sheet, without the phone presentation, when a side panel would leave 760 px or less", async () => {
    width = 1100;
    mount();
    await loaded();
    expect(location.search).toBe("");
    fireEvent.click(rowButton("lode1"));
    await waitFor(() => expect(container.querySelector(".run-sheet")).not.toBeNull());
    window.dispatchEvent(new Event("resize"));
    expect(container.querySelector(".run-sheet")).not.toBeNull();
    expect(container.querySelector(".conversation-page")!.hasAttribute("data-phone")).toBe(false);
  });

  it("uses the phone presentation when the column is 760 px wide or less, also with no panel open", async () => {
    width = 760;
    mount();
    await loaded();
    expect(container.querySelector(".conversation-page")!.hasAttribute("data-phone")).toBe(true);
  });

  it("shows the Asking rows of a first agent whose chat cannot be read", async () => {
    const base = detail();
    const ended = { status: "done" as const, endedAt: NOW - 1000 };
    conversation = detail({ endedAt: NOW, first: { ...base.first, status: "done", waitingFor: undefined },
      runs: [{ ...base.runs[0]!, ...ended, waitingFor: undefined }] });
    mount("/agent-conversations/c1?run=first");
    await loaded();
    await waitFor(() => expect(container.querySelector("section.agent-run")?.textContent).toContain("aren’t available here"));
    expect(container.querySelector("section.agent-run")!.textContent).toMatch(/Ask(ing|ed)\s*Pom/);
  });

  it("keeps one Asking row per run that came over a link, without a call ID", async () => {
    const base = detail();
    const ended = { status: "done" as const, endedAt: NOW - 1000, waitingFor: undefined, toolCallId: "" };
    conversation = detail({ endedAt: NOW, first: { ...base.first, status: "done", waitingFor: undefined },
      runs: [{ ...base.runs[0]!, ...ended }, { ...base.runs[0]!, ...ended, id: "connie1", agentId: "connie", name: "Connie" }] });
    mount("/agent-conversations/c1?run=first");
    await loaded();
    await waitFor(() => expect(container.querySelector("section.agent-run")?.textContent).toMatch(/Pom.*Connie/s));
  });

  it("reads a run on a linked gateway through its conversation", async () => {
    const base = detail();
    conversation = detail({ runs: [{ ...base.runs[0]!, agentId: "pom@studio", gateway: "studio", callerAgentId: "iris" }] });
    mount("/agent-conversations/c1?run=pom1");
    await loaded();
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input)))
      .toContain("/api/agent-conversations/c1/runs/pom1"));
  });

  it("adds new steps of a run on a linked gateway while its detail is open", async () => {
    const base = detail();
    const remote = { ...base.runs[0]!, agentId: "pom@studio", gateway: "studio", status: "working" as const, waitingFor: undefined };
    conversation = detail({ runs: [remote] });
    const step = (id: string, command: string) => ({ role: "assistant" as const, id, text: "", timestamp: NOW, toolCallCount: 1,
      reasoning: [], toolCalls: [{ id, name: "bash", status: "done" as const, isError: false, arguments: { command } }] });
    const items = [step("s1", "echo one")];
    const serve = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith("/api/agent-conversations/c1/runs/pom1")
      ? Response.json({ ...remote, hopLimit: 3, steps: { items: [...items], live: null }, children: [], path: [{ agentId: "pom", name: "Pom" }] })
      : serve(input, init));
    mount("/agent-conversations/c1?run=pom1");
    await loaded();
    const view = () => container.querySelector<HTMLElement>("section.agent-run")!;
    await waitFor(() => expect(view()?.textContent).toContain("echo one"));
    items.push(step("s2", "echo two"));
    await waitFor(() => expect(view().textContent).toContain("echo two"), { timeout: 5_000 });
  }, 10_000);

  it("names the linked gateway, and shows that it is offline with a note in the run", async () => {
    const base = detail();
    const since = new Date(2026, 11, 17, 16, 40).getTime();
    const remote = { ...base.runs[0]!, agentId: "pom@Mac-Studio", gateway: "Mac-Studio", status: "working" as const, waitingFor: undefined };
    conversation = detail({ runs: [{ ...remote, offlineSince: since, needsOk: true }] });
    mount("/agent-conversations/c1?run=pom1");
    await loaded();
    expect(rowButton("pom1").textContent).toContain("Pom@Mac-Studio");
    expect(getByRole(rowButton("pom1"), "img", { name: "Offline" })).toBeTruthy();
    expect(getByText(rowButton("pom1"), "Mac-Studio is offline")).toBeTruthy();
    const view = () => container.querySelector<HTMLElement>("section.agent-run")!;
    await waitFor(() => expect(view()?.querySelector(".agent-run-offline")).toBeTruthy());
    expect(view().querySelector(".agent-run-offline")!.textContent).toBe(
      "Mac-Studio went offline yesterday at 4:40 PM. Pom may still be working there, and the report arrives when it’s back. After 1 hour, Iris goes on without it.");
    const head = view().querySelector("header")!;
    expect(head.textContent).toContain("Mac-Studio is offline");
    expect(head.textContent).not.toContain("@Mac-Studio");

    conversation = detail({ runs: [remote] });
    changed();
    await waitFor(() => expect(view().querySelector(".agent-run-offline")).toBeNull());
    await waitFor(() => expect(view().querySelector("header")!.textContent).toContain("@Mac-StudioWorking"));
  });

  it("names who stopped a run by the first name", async () => {
    const base = detail();
    conversation = detail({ runs: [{ ...base.runs[0]!, status: "stopped", endedAt: NOW, stoppedBy: "Thinh Dinh" }] });
    mount();
    await loaded();
    expect(rowButton("pom1").textContent).toContain("Stopped by Thinh");
    expect(rowButton("pom1").textContent).not.toContain("Stopped by Thinh Dinh");
  });
});

describe("conversation page of a job or a webhook", () => {
  const job = { run: "job:brief:1", name: "Morning brief", kind: "job" as const, schedule: { cron: "15 10 * * 1-5", tz: "UTC" } };
  const fromSource = (source: NonNullable<AgentConversationDetail["origin"]["source"]>) => {
    const base = detail();
    const origin = { ...base.first.origin as Extract<AgentConversationDetail["first"]["origin"], { kind: "chat" }>, source };
    conversation = detail({ origin: { agentId: "iris", name: "Iris", conversation: source.run, source },
      first: { ...base.first, origin }, runs: base.runs.map((item) => ({ ...item, origin })) });
  };

  it.each([
    [job, "Schedule", /^Weekdays at /, "the job owner"],
    [{ run: "webhook:deploy-failed:d1", name: "deploy-failed", kind: "webhook" as const }, "Webhook", /^deploy-failed$/, "the webhook owner"],
    [{ ...job, team: true as const }, "Schedule", /^Weekdays at /, "the team"],
  ])("names the source in place of a person, with a link to its run page (%#)", async (source, word, linkName, access) => {
    fromSource(source);
    mount();
    await loaded();
    const link = getByRole(container, "link", { name: linkName });
    expect(link.getAttribute("href")).toBe(`/chat/iris?run=${encodeURIComponent(source.run)}`);
    expect(text()).toContain(`Agents in this conversation only see agents ${access} can use.`);
    expect(container.querySelector(".conversation-request b")!.textContent).toBe(word);
    expect(rowButton("first").textContent).toContain(`${word} asked:`);
    expect(text()).not.toContain("via web");
    expect(container.querySelector(".conversation-head")!.textContent).not.toContain("Thinh");
  });

  it.each([
    [job, "Schedule", "Runs with the job owner’s access"],
    [{ run: "webhook:d:1", name: "d", kind: "webhook" as const }, "Webhook", "Runs with the webhook owner’s access"],
    [{ ...job, team: true as const }, "Schedule", "Runs with the team’s access"],
  ])("starts the path of a run detail with the source and says whose access it uses (%#)", async (source, word, footer) => {
    fromSource(source);
    const value = conversation as AgentConversationDetail;
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => String(input).includes("/agent-runs/pom1")
      ? Response.json({ ...value.runs[0]!, hopLimit: 3, steps: { items: [], live: null }, children: [], path: [{ agentId: "pom", name: "Pom" }] })
      : base(input, init)));
    mount("/agent-conversations/c1?run=pom1");
    const path = await waitFor(() => getByRole(container, "list", { name: "Path" }));
    expect(getByRole(path, "link", { name: word }).getAttribute("href")).toBe(`/chat/iris?run=${encodeURIComponent(source.run)}`);
    expect(path.textContent).not.toContain("Thinh");
    getByText(container, footer);
  });

  it("says in the detail of the first agent that a schedule asked", async () => {
    fromSource(job);
    mount("/agent-conversations/c1?run=first");
    await waitFor(() => getByText(container, /^Asked by a schedule/));
  });
});

describe("conversation page of a room conversation", () => {
  const origin = { kind: "room" as const, agentId: "iris", roomId: "launch", room: "Launch review", threadId: "th_1",
    thread: "Picker colors", request: "Get Rooms ready", user: { name: "Lena Ortiz" } };
  const inRoom = (canStop: boolean) => {
    const base = detail();
    conversation = detail({
      origin: { agentId: "iris", name: "Iris", conversation: "thread:th_1", user: origin.user,
        room: { id: "launch", name: "Launch review", threadId: "th_1", thread: "Picker colors" } },
      user: origin.user, canStop,
      first: { ...base.first, origin, callerName: "Lena Ortiz" }, runs: base.runs.map((item) => ({ ...item, origin })),
    });
  };

  it("shows the room as origin and who can see it, and reads a run through the room", async () => {
    inRoom(false);
    const fallback = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => String(input) === "/api/rooms/launch/agent-runs/pom1"
      ? Response.json({ ...(conversation as AgentConversationDetail).runs[0], canStop: false, hopLimit: 3, steps: { items: [], live: null }, children: [] })
      : fallback(input, init)));
    mount("/agent-conversations/c1?run=pom1");
    await waitFor(() => expect(run()).toEqual(["Pom’s run"]));
    await waitFor(() => expect(text()).toContain("Lena in # Launch review · Picker colors·started"));
    expect(text()).toContain("Everyone in this room can see this run.");
    expect(text()).not.toContain("you hear back once");
    expect(text()).not.toContain("only see agents");
    expect(queryByRole(container, "button", { name: "Stop conversation" })).toBeNull();
    expect(queryByRole(container, "button", { name: "Stop" })).toBeNull();
  });

  it("offers Stop conversation to a member who can stop it", async () => {
    inRoom(true);
    mount();
    await loaded();
    fireEvent.click(getByRole(container, "button", { name: "Stop conversation" }));
    fireEvent.click(getByRole(document.body.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!, "button", { name: "Stop conversation" }));
    await waitFor(() => expect(stops).toBe(1));
  });

  it("says that a conversation is not available without access to the room", async () => {
    conversation = 404;
    mount();
    await waitFor(() => getByText(container, "This conversation isn’t available"));
  });
});
