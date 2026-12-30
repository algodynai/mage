// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getAllByRole, getByRole, getByText, queryByRole, queryByText, waitFor, within } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import type { AgentConversation, AgentConversationRunsResponse, AgentConversationsResponse, AgentRun } from "@mage/shared/types";
import type { LocalProfile } from "@mage/shared/local-profile";
import { AgentConversations } from "./AgentConversations";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { resetLocalProfileForTests, saveLocalPhoto } from "../api/local-profile";

let signedIn: { name: string; image: string } | undefined;
let profile: LocalProfile;
vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: signedIn ? { user: { id: "u1", ...signedIn } } : null }) }));

const minute = 60_000;
/** A fixed local noon, so that the day groups do not depend on the time of the test run. */
const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime();

const run = (patch: Partial<AgentRun> & Pick<AgentRun, "id" | "agentId" | "name">): AgentRun => ({
  conversationId: "c1", parentRunId: null, callerAgentId: "iris", callerName: "Iris", toolCallId: patch.id,
  origin: { kind: "chat", agentId: "iris", conversation: "main", request: "Get Rooms ready", title: "Get Rooms ready to launch" },
  task: "Clear the blockers", status: "working", waits: [], startedAt: NOW - 2 * minute, hop: 1, ...patch,
});
const conversation = (patch: Partial<AgentConversation> & Pick<AgentConversation, "id" | "title" | "runs">): AgentConversation => ({
  origin: { agentId: "iris", name: "Iris", place: "Main" }, request: patch.title, startedAt: NOW - 18 * minute - 24_000, hopLimit: 3, ...patch,
});

const rooms = () => conversation({ id: "c1", title: "Get Rooms ready to launch", runs: [
  run({ id: "pom1", agentId: "pom", name: "Pom", status: "waiting", task: "Clear the blockers", waitingFor: [{ runId: "lode1", agentId: "lode", name: "Lode" }] }),
  run({ id: "lode1", parentRunId: "pom1", agentId: "lode", name: "Lode", callerAgentId: "pom", callerName: "Pom", task: "Fix ALG-898" }),
  run({ id: "connie1", agentId: "connie", name: "Connie", task: "Draft the notes" }),
] });
const review = () => conversation({ id: "c2", title: "Weekly portfolio review", startedAt: NOW - 100 * minute, endedAt: NOW - 92 * minute, runs: [
  run({ id: "ray1", agentId: "ray", name: "Ray", status: "done", endedAt: NOW - 95 * minute }),
  run({ id: "jesse1", agentId: "jesse", name: "Jesse", status: "failed", error: "Boursorama login expired.\nstack", endedAt: NOW - 92 * minute }),
] });
const brief = () => conversation({ id: "c3", title: "Morning brief", startedAt: NOW - 3 * 86_400_000 - 440_000, endedAt: NOW - 3 * 86_400_000, runs: [
  run({ id: "gordon1", agentId: "gordon", name: "Gordon", callerAgentId: "iris", status: "done", hop: 3, endedAt: NOW - 3 * 86_400_000 }),
] });

const agents = [{ agentId: "connie", name: "Connie" }, { agentId: "iris", name: "Iris" }, { agentId: "pom", name: "Pom" }];
let listResponse: (query: URLSearchParams) => Partial<AgentConversationsResponse> | number;
let runsResponse: (query: URLSearchParams) => Partial<AgentConversationRunsResponse> | number;
let links: string[];
/** The answer of Mac-Studio: a page, a status, or a promise that the test settles. */
let remoteResponse: (query: URLSearchParams, path: string) => object | number | Promise<object | number>;
let requests: string[];
let stopped: string[];
let sockets: FakeSocket[];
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
  send() {}
  close() {}
}
const changed = (runId = "lode1") => {
  for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ type: "agent_run_changed", runId, status: "done" }) });
};

const page = (body: object) => ({ user: { name: "Thinh Dinh" }, counts: { conversations: 1, agents: 2 }, agents, ...body });

function mount(url = "/agent-conversations") {
  history.replaceState({}, "", url);
  dispose = render(() => <Router><Route path="/agent-conversations" component={AgentConversations} />
    <Route path="/agent-conversations/:id" component={() => <p>Conversation page</p>} />
    <Route path="/settings/general" component={() => <p>Settings page</p>} /></Router>, container);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  requests = [];
  signedIn = undefined;
  profile = { name: "Thinh Dinh", email: null, photoUrl: null, gravatarUrl: null };
  links = [];
  remoteResponse = () => ({ running: [], items: [] });
  stopped = [];
  sockets = [];
  listResponse = () => ({ running: [rooms()], items: [review(), brief()] });
  runsResponse = () => ({ items: rooms().runs });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.origin);
    const path = decodeURIComponent(url.pathname);
    if (path.startsWith("/api/me/profile")) return Response.json(profile);
    if (path === "/api/relay/gateways") return Response.json({ gateways: links.map((name) => ({ name })) });
    if (path.startsWith("/api/relay/gateways/Mac-Studio/api/agent-conversations")) {
      requests.push(path + url.search);
      const body = await remoteResponse(url.searchParams, path);
      if (typeof body !== "number") return Response.json({ counts: { conversations: 0, agents: 0 }, agents: [], live: [], ...body });
      return Response.json(body === 403 ? { error: "relay_unavailable" } : {}, { status: body });
    }
    const list = path === "/api/agent-conversations" ? listResponse : path === "/api/agent-conversations/runs" ? runsResponse : undefined;
    if (list) {
      requests.push(path + url.search);
      const body = list(url.searchParams);
      return typeof body === "number" ? Response.json({}, { status: body }) : Response.json(page(body));
    }
    const stop = path.match(/agent-runs\/([^/]+)\/stop$/);
    if (stop && init?.method === "POST") { stopped.push(stop[1]!); return Response.json({ status: "stopped" }); }
    const detail = path.match(/^\/api\/agents\/([^/]+)\/agent-runs\/([^/]+)$/);
    if (detail) {
      const found = [...rooms().runs, ...review().runs, ...brief().runs].find((entry) => entry.id === detail[2]);
      return found ? Response.json({ ...found, hopLimit: 3, steps: { items: [], live: null }, children: found.id === "pom1" ? [rooms().runs[1]] : [] })
        : Response.json({}, { status: 404 });
    }
    return Response.json({});
  }));
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  resetCapabilitiesForTests();
  resetLocalProfileForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const text = (element: Element) => element.textContent!.replace(/\s+/g, " ").trim();
const group = (name: string) => getByRole(container, "region", { name: new RegExp(`^${name}`) });
const title = (name: string) => queryByRole(container, "link", { name }) ?? getByRole(container, "button", { name });
const entry = (name: string) => title(name).closest("article")!;
const who = () => entry("Get Rooms ready to launch").querySelector(".agent-conversations-page-who")!;
const loaded = () => waitFor(() => title("Get Rooms ready to launch"));

describe("Conversations view", () => {
  it("shows the counts, running conversations with their tree, and ended ones by day", async () => {
    mount();
    await loaded();
    getByText(container, "1 conversation running · 2 agents working");
    expect(text(group("Running now"))).toContain("Running now1");
    expect(text(entry("Get Rooms ready to launch"))).toContain("18:24");
    expect(text(entry("Get Rooms ready to launch"))).toContain("Thinh in Iris · Main·4 agents · 2 working");
    expect(getAllByRole(entry("Get Rooms ready to launch"), "img", { name: "Working" }).length).toBeGreaterThan(0);
    const tree = within(entry("Get Rooms ready to launch")).getAllByRole("listitem").map(text);
    expect(tree).toEqual([
      expect.stringContaining("IrisWaiting for Pom, Connie"),
      expect.stringMatching(/^PomWaiting for LodeClear the blockers/),
      expect.stringMatching(/^Lode2:00Fix ALG-898/),
      expect.stringMatching(/^Connie2:00Draft the notes/),
    ]);
    const today = group("Earlier today");
    expect(text(today)).toContain("Jesse failed: Boursorama login expired.");
    expect(text(today)).not.toContain("stack");
    getByRole(today, "img", { name: "Failed" });
    expect(text(group("Earlier this week"))).toContain("Done in 7:20 · Iris and Gordon used all 3 hops");
  });
});

const offlineGateway = () => ({ ...rooms(), runs: rooms().runs.map((item) => item.id === "pom1"
  ? { ...item, agentId: "pom@Mac-Studio", gateway: "Mac-Studio", offlineSince: NOW - minute } : item) });
describe("A linked gateway that is offline", () => {
  it("shows its live run as offline in the tree", async () => {
    listResponse = () => ({ running: [offlineGateway()], items: [] });
    mount();
    await loaded();
    const tree = within(entry("Get Rooms ready to launch")).getAllByRole("listitem");
    const pom = tree.find((item) => /^Pom/.test(text(item)))!;
    expect(text(pom)).toMatch(/^PomMac-Studio is offline/);
    getByRole(tree[1]!, "img", { name: "Offline" });
    expect(tree.filter((item) => text(item).includes("is offline"))).toHaveLength(1);
  });
});

const table = () => getByRole(container, "table");
const rows = () => within(table()).getAllByRole("row").slice(1);
const search = () => getByRole(container, "searchbox", { name: "Find a run" }) as HTMLInputElement;
const type = (value: string) => fireEvent.input(search(), { target: { value } });
const choose = (name: string) => {
  fireEvent.click(title(`Agent: ${new URLSearchParams(location.search).get("agent") ? "Pom" : "Any agent"}`));
  fireEvent.click(getByRole(container, "menuitemradio", { name }));
};
const last = () => requests.at(-1)!;

describe("URL and views", () => {
  it("lists all runs in a table", async () => {
    runsResponse = () => ({ items: [
      run({ id: "old", agentId: "gordon", name: "Gordon", task: "Old task", status: "done", startedAt: NOW - 9 * 86_400_000, endedAt: NOW - 9 * 86_400_000 + 1000 }),
      run({ id: "lode1", agentId: "lode", name: "Lode", callerAgentId: "pom", callerName: "Pom", task: "Fix ALG-898" }),
    ] });
    mount("/agent-conversations?view=runs");
    await waitFor(() => table());
    expect(within(table()).getAllByRole("columnheader").map(text)).toEqual(["From → To", "Task", "Status", "Started", "Conversation"]);
    expect(rows().map(text)).toEqual([
      "PomLodeFix ALG-8982:0011:58 AMGet Rooms ready to launch",
      "IrisGordonOld taskDone in 0:01Dec 9Get Rooms ready to launch",
    ]);
  });

  it("shows a run of an offline gateway as offline in the table", async () => {
    runsResponse = () => ({ items: offlineGateway().runs });
    mount("/agent-conversations?view=runs");
    await waitFor(() => table());
    const pom = rows().find((item) => text(item).includes("Clear the blockers"))!;
    expect(text(pom)).toContain("Mac-Studio is offline");
    getByRole(pom, "img", { name: "Offline" });
    expect(rows().filter((item) => text(item).includes("Mac-Studio is offline"))).toHaveLength(1);
  });

  it("keeps the view, the agent and the search in the URL, and Back restores them", async () => {
    mount();
    await loaded();
    const start = history.length;
    fireEvent.click(getByRole(container, "radio", { name: "All runs" }));
    await waitFor(() => table());
    choose("Pom");
    await waitFor(() => expect(last()).toBe("/api/agent-conversations/runs?agent=pom"));
    expect(location.search).toBe("?view=runs&agent=pom");
    expect(history.length).toBe(start + 2);
    const before = requests.length;
    type("cra");
    await vi.advanceTimersByTimeAsync(200);
    type("crash");
    await vi.advanceTimersByTimeAsync(200);
    expect(requests.length).toBe(before);
    await vi.advanceTimersByTimeAsync(100);
    await waitFor(() => expect(last()).toBe("/api/agent-conversations/runs?agent=pom&q=crash"));
    // Typing replaces the entry.
    expect(history.length).toBe(start + 2);
    history.back();
    await waitFor(() => expect(location.search).toBe("?view=runs"));
    await waitFor(() => expect(search().value).toBe(""));
  });

  it("restores a copied address, and clears agent and search after no match", async () => {
    listResponse = (query) => query.get("q") ? { running: [], items: [] } : { running: [rooms()], items: [] };
    mount("/agent-conversations?agent=pom&q=zebra");
    await waitFor(() => getByText(container, "No runs match."));
    expect(search().value).toBe("zebra");
    expect(requests[0]).toBe("/api/agent-conversations?agent=pom&q=zebra");
    title("Agent: Pom");
    expect(queryByText(container, "Running now")).toBeNull();
    fireEvent.click(title("Clear filters"));
    await loaded();
    expect(location.search).toBe("");
    expect(search().value).toBe("");
    expect(document.activeElement).toBe(search());
  });

  it("shows the photo of the signed-in user on their conversations", async () => {
    setCapabilitiesForTests({ multiUser: true, extensions: { agentConversations: true } });
    signedIn = { name: "Thinh Dinh", image: "data:image/png;base64,dGQ=" };
    mount();
    await waitFor(() => expect(container.querySelector(`.agent-conversations-page-who img[src="${signedIn!.image}"]`)).toBeTruthy());
  });

  it("shows the local photo on the conversations of a single user", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { agentConversations: true } });
    profile.photoUrl = "data:image/png;base64,bG9jYWw=";
    mount();
    await waitFor(() => expect(who().querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,bG9jYWw="));
  });

  it("shows the Gravatar photo of a single user without an uploaded photo", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { agentConversations: true } });
    profile.gravatarUrl = "https://gravatar.com/avatar/abc?d=404";
    mount();
    await waitFor(() => expect(who().querySelector("img")?.getAttribute("src")).toBe("https://gravatar.com/avatar/abc?d=404"));
  });

  it("shows the photo of a single user who has no name next to You", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { agentConversations: true } });
    profile = { ...profile, name: null, photoUrl: "data:image/png;base64,bm9uYW1l" };
    listResponse = () => ({ running: [rooms()], items: [], user: undefined });
    mount();
    await waitFor(() => expect(who().querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,bm9uYW1l"));
    expect(text(who())).toContain("You in Iris · Main");
  });

  it("shows the initial of a single user without a photo", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { agentConversations: true } });
    mount();
    await loaded();
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(50);
    expect(who().querySelector("img")).toBeNull();
    expect(who().querySelector("[aria-hidden=\"true\"]")?.textContent).toBe("TD");
  });

  it("does not give the local photo to a person with another name", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { agentConversations: true } });
    profile = { ...profile, name: "Ada Lovelace", photoUrl: "data:image/png;base64,YWRh" };
    mount();
    await loaded();
    await vi.advanceTimersByTimeAsync(50);
    expect(who().querySelector("img")).toBeNull();
    expect(who().querySelector("[aria-hidden=\"true\"]")?.textContent).toBe("TD");
  });

  it("shows a new photo from Settings, and removes it, on an open page", async () => {
    setCapabilitiesForTests({ multiUser: false, extensions: { agentConversations: true } });
    mount();
    await loaded();
    await vi.advanceTimersByTimeAsync(50);
    profile = { ...profile, photoUrl: "data:image/png;base64,bmV3" };
    await saveLocalPhoto(new File(["new"], "new.png", { type: "image/png" }));
    await waitFor(() => expect(who().querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,bmV3"));
    profile = { ...profile, photoUrl: null };
    await saveLocalPhoto();
    await waitFor(() => expect(who().querySelector("img")).toBeNull());
  });

  it("shows the avatar of the agent from a copied address in the agent button", async () => {
    listResponse = () => ({ running: [rooms()], items: [], agents: [{ agentId: "pom", name: "Pom", avatar: "data:image/png;base64,cG9t" }] });
    mount("/agent-conversations?agent=pom");
    await waitFor(() => expect(title("Agent: Pom").querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,cG9t"));
  });
});

describe("states", () => {
  it("shows Loading, then an error with Retry", async () => {
    listResponse = () => 500;
    mount();
    getByRole(container, "heading", { name: "Agent Conversations" });
    getByText(container, "Loading…");
    await waitFor(() => getByText(container, "Couldn’t load agent conversations."));
    listResponse = () => ({ running: [rooms()], items: [] });
    fireEvent.click(title("Retry"));
    await loaded();
  });

  it("explains an empty Conversations view", async () => {
    listResponse = () => ({ counts: { conversations: 0, agents: 0 }, running: [], items: [] });
    mount();
    await waitFor(() => getByText(container, "Nothing running right now."));
    getByText(container, "Nothing running");
    expect(text(group("Running now"))).toContain("When one agent asks another, their conversation shows up here while it works.");
  });

  it("explains an empty All runs view", async () => {
    runsResponse = () => ({ counts: { conversations: 0, agents: 0 }, items: [] });
    mount("/agent-conversations?view=runs");
    await waitFor(() => getByText(container, "No runs yet."));
  });

  it("names a stopped conversation and an untitled thread of an unknown user", async () => {
    listResponse = () => ({ user: undefined, running: [], items: [
      { ...review(), origin: { agentId: "pom", name: "Pom", place: "Thread" }, runs: [run({ id: "s1", agentId: "lode", name: "Lode", status: "stopped", stoppedBy: "Thinh", endedAt: NOW })] },
    ] });
    mount();
    await waitFor(() => getByRole(container, "img", { name: "Stopped" }));
    expect(text(entry("Weekly portfolio review"))).toContain("You in Pom · Thread·Stopped by Thinh");
  });

  it("says that the page is not available while Natural conversations is off", async () => {
    listResponse = () => 404;
    mount();
    await waitFor(() => getByText(container, "Agent Conversations isn’t available"));
    getByText(container, "Turn on Natural conversations in Settings to use it.");
    fireEvent.click(getByRole(container, "link", { name: "Open Settings" }));
    await waitFor(() => getByText(container, "Settings page"));
  });
});

const treeRow = (name: RegExp) => within(entry("Get Rooms ready to launch")).getByRole("link", { name });

describe("links to the conversation page", () => {
  const href = (element: Element) => element.getAttribute("href");

  it("links an entry, the first agent and each tree row", async () => {
    mount();
    await loaded();
    const running = within(entry("Get Rooms ready to launch"));
    expect(href(title("Get Rooms ready to launch"))).toBe("/agent-conversations/c1");
    expect(running.getAllByRole("link").map(href)).toEqual([
      "/agent-conversations/c1", "/agent-conversations/c1?run=first", "/agent-conversations/c1?run=pom1",
      "/agent-conversations/c1?run=lode1", "/agent-conversations/c1?run=connie1",
    ]);
  });

  it("links each table row, and a click on the row follows it", async () => {
    mount("/agent-conversations?view=runs");
    await waitFor(() => getByRole(container, "table"));
    const table = getByRole(container, "table");
    expect(href(within(table).getAllByRole("link")[0]!)).toContain("/agent-conversations/c1?run=");
    fireEvent.click(within(table).getByText("Fix ALG-898"));
    await waitFor(() => expect(location.pathname + location.search).toBe("/agent-conversations/c1?run=lode1"));
  });
});

describe("live update and pages", () => {
  it("reads again after an event and keeps the focused row", async () => {
    mount();
    await loaded();
    const row = treeRow(/Fix ALG-898/);
    row.focus();
    const moved = rooms();
    moved.runs[1] = { ...moved.runs[1]!, status: "done", endedAt: NOW };
    listResponse = () => ({ running: [moved], items: [review()] });
    changed();
    await waitFor(() => expect(text(treeRow(/Fix ALG-898/))).toContain("Done in 2:00"));
    expect(treeRow(/Fix ALG-898/)).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  it("loads more, merges by ID, and reads the loaded pages again when a live entry ended", async () => {
    listResponse = (query) => query.get("before") === "p2" ? { running: [], items: [brief()] } : { running: [rooms()], items: [review()], next: "p2" };
    mount();
    await loaded();
    // The last group is not complete, so it has no count.
    expect(text(group("Earlier today")).startsWith("Earlier todayWeekly")).toBe(true);
    fireEvent.click(title("Load more"));
    await waitFor(() => title("Morning brief"));
    expect(queryByRole(container, "button", { name: "Load more" })).toBeNull();
    changed();
    await vi.advanceTimersByTimeAsync(1100);
    title("Morning brief");
    expect(getAllByRole(container, "article")).toHaveLength(3);
    const ended = { ...rooms(), endedAt: NOW, runs: rooms().runs.map((item) => ({ ...item, status: "done" as const, endedAt: NOW })) };
    // The new first page does not hold it, so the page reads both loaded pages again.
    listResponse = (query) => query.get("before") === "p3" ? { running: [], items: [ended, brief()] } : { running: [], items: [review()], next: "p3" };
    requests.length = 0;
    changed();
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(requests).toContain("/api/agent-conversations?before=p3"));
    await waitFor(() => expect(text(group("Earlier today"))).toContain("Get Rooms ready to launch"));
    expect(getAllByRole(container, "article")).toHaveLength(3);
  });

  it("drops an entry that the refreshed range no longer holds", async () => {
    listResponse = () => ({ running: [], items: [review(), brief()], next: "p2" });
    mount();
    await waitFor(() => title("Weekly portfolio review"));
    listResponse = () => ({ running: [], items: [brief()], next: "p2" });
    changed();
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(queryByRole(container, "button", { name: "Weekly portfolio review" })).toBeNull());
    title("Morning brief");
  });

  it("drops an older entry that a rename takes out of the search", async () => {
    listResponse = (query) => query.get("before") ? { running: [], items: [brief()] } : { running: [], items: [review()], next: "p2" };
    mount("/agent-conversations?q=br");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => title("Morning brief"));
    listResponse = (query) => query.get("before") ? { running: [], items: [] } : { running: [], items: [review()], next: "p2" };
    changed("gordon1");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(queryByRole(container, "button", { name: "Morning brief" })).toBeNull());
    title("Weekly portfolio review");
  });

  it("shows an older entry that a rename adds to the search", async () => {
    listResponse = (query) => query.get("before") ? { running: [], items: [brief()] } : { running: [], items: [review()], next: "p2" };
    mount("/agent-conversations?q=br");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => title("Morning brief"));
    const renamed = { ...review(), id: "c9", title: "Harvest brief", endedAt: NOW - 4 * 86_400_000,
      runs: [run({ id: "ray9", agentId: "ray", name: "Ray", conversationId: "c9", status: "done" })] };
    listResponse = (query) => query.get("before")
      ? { running: [], items: [brief(), renamed] } : { running: [], items: [review()], next: "p2" };
    changed("ray9");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => title("Harvest brief"));
    title("Morning brief");
  });

  it("keeps the last loaded row when a live run ends and moves the page limits", async () => {
    const at = (id: string, task: string, minutes: number, status: AgentRun["status"] = "done") =>
      run({ id, agentId: "pom", name: "Pom", task, status, startedAt: NOW - minutes * minute });
    const [newest, middle, oldest] = [at("a", "Newest task", 10), at("b", "Middle task", 20), at("c", "Oldest task", 30)];
    runsResponse = (query) => query.get("before") ? { items: [oldest] } : { items: [at("l", "Live task", 1, "working"), newest, middle], next: "p2" };
    mount("/agent-conversations?view=runs");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("Oldest task"));
    // The ended run now takes a place of the first page, so two pages no longer reach the oldest run.
    const pages: Record<string, object> = { q2: { items: [middle], next: "q3" }, q3: { items: [oldest] } };
    runsResponse = (query) => pages[query.get("before") ?? ""] ?? { items: [at("l", "Live task", 1), newest], next: "q2" };
    changed("l");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(rows().map(text).join()).toMatch(/Live task.*Newest task.*Middle task.*Oldest task/));
  });

  it("shows an older run that a rename adds to the search, when the event names a loaded run", async () => {
    const at = (id: string, task: string, minutes: number) =>
      run({ id, agentId: "pom", name: "Pom", task, status: "done", startedAt: NOW - minutes * minute });
    // Only the older run is of another conversation.
    const [newest, renamed] = [at("n", "Crash report", 1), at("r", "Renamed thread run", 20)].map((item) => ({ ...item, conversationId: "c2" }));
    const older = at("o", "Crash notes", 9);
    runsResponse = (query) => query.get("before") ? { items: [older] } : { items: [newest], next: "p2" };
    mount("/agent-conversations?view=runs&q=crash");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("Crash notes"));
    runsResponse = (query) => query.get("before") ? { items: [older, renamed] } : { items: [newest], next: "p2" };
    changed("n");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(text(table())).toContain("Renamed thread run"));
  });

  it("keeps runs of the same millisecond when a live run ends and moves the page limits", async () => {
    // The gateway orders equal start times by ID, highest first.
    const at = (id: string, task: string, status: AgentRun["status"] = "done") =>
      run({ id, agentId: "pom", name: "Pom", task, status, startedAt: NOW - 10 * minute });
    const [c, b, a] = [at("c", "Third task"), at("b", "Second task"), at("a", "First task")];
    runsResponse = (query) => query.get("before") ? { items: [a] } : { items: [at("d", "Live task", "working"), c, b], next: "p2" };
    mount("/agent-conversations?view=runs");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("First task"));
    const pages: Record<string, object> = { q2: { items: [b], next: "q3" }, q3: { items: [a] } };
    runsResponse = (query) => pages[query.get("before") ?? ""] ?? { items: [at("d", "Live task"), c], next: "q2" };
    changed("d");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(rows().map(text).join()).toMatch(/Live task.*Third task.*Second task.*First task/));
  });

  it("reads older run pages again when an event names a run that is not loaded", async () => {
    const newest = run({ id: "n1", agentId: "pom", name: "Pom", task: "Newest task", status: "done" });
    const older = run({ id: "o1", agentId: "pom", name: "Pom", task: "Older task", status: "done", startedAt: NOW - 90 * minute });
    runsResponse = (query) => query.get("before") ? { items: [older] } : { items: [newest], next: "p2" };
    mount("/agent-conversations?view=runs&agent=pom");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("Older task"));
    runsResponse = (query) => query.get("before") ? { items: [] } : { items: [newest], next: "p2" };
    changed("last-run-of-another-agent");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(text(table())).not.toContain("Older task"));
  });

  it("drops an older run when the viewer loses access to its agent, which stays in the filter", async () => {
    const newest = run({ id: "n1", agentId: "pom", name: "Pom", callerAgentId: "bird", callerName: "Bird", task: "Newest task", status: "done" });
    const older = run({ id: "o1", agentId: "bird", name: "Bird", conversationId: "c2", task: "Guard the nest", status: "done", startedAt: NOW - 90 * minute });
    runsResponse = (query) => query.get("before")
      ? { access: "bird,pom", items: [older] } : { access: "bird,pom", items: [newest], next: "p2" };
    mount("/agent-conversations?view=runs");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("Guard the nest"));
    runsResponse = (query) => query.get("before") ? { access: "pom", items: [] } : { access: "pom", items: [newest], next: "p2" };
    changed("n1");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(text(table())).not.toContain("Guard the nest"));
    expect(text(table())).toContain("Newest task");
  });

  it("drops loaded runs when the read after an access change fails", async () => {
    const newest = run({ id: "n1", agentId: "pom", name: "Pom", task: "Newest task", status: "done" });
    const older = run({ id: "o1", agentId: "bird", name: "Bird", conversationId: "c2", task: "Guard the nest", status: "done", startedAt: NOW - 90 * minute });
    const counts = { conversations: 0, agents: 0 };
    runsResponse = (query) => query.get("before")
      ? { access: "bird,pom", counts, items: [older] } : { access: "bird,pom", counts, items: [newest], next: "p2" };
    mount("/agent-conversations?view=runs");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("Guard the nest"));
    runsResponse = (query) => query.get("before") ? 500 : { access: "pom", counts, items: [newest], next: "p2" };
    changed("n1");
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => getByText(container, "Couldn’t load agent conversations."));
    expect(queryByText(container, "Guard the nest")).toBeNull();
  });

  it("drops loaded runs when an older read ends after Load more showed an access change", async () => {
    const newest = run({ id: "n1", agentId: "pom", name: "Pom", task: "Newest task", status: "done" });
    const older = run({ id: "o1", agentId: "bird", name: "Bird", conversationId: "c2", task: "Guard the nest", status: "done", startedAt: NOW - 90 * minute });
    const counts = { conversations: 0, agents: 0 };
    runsResponse = (query) => query.get("before")
      ? { access: "bird,pom", counts, items: [older], next: "p3" } : { access: "bird,pom", counts, items: [newest], next: "p2" };
    mount("/agent-conversations?view=runs");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("Guard the nest"));
    // A refresh leaves before the access change, and its answer arrives after Load more.
    const answer = fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let hold = true;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!hold || String(input).includes("before=")) return answer(input, init);
      hold = false;
      const response = await answer(input, init);
      await held;
      return response;
    }));
    changed("n1");
    await vi.advanceTimersByTimeAsync(1100);
    runsResponse = (query) => query.get("before") ? { access: "pom", counts, items: [] } : 500;
    fireEvent.click(title("Load more"));
    await vi.advanceTimersByTimeAsync(100);
    release();
    await waitFor(() => getByText(container, "Couldn’t load agent conversations."));
    expect(queryByText(container, "Guard the nest")).toBeNull();
  });

  it("drops loaded runs when Load more shows that the access changed", async () => {
    const at = (id: string, task: string, minutes: number) =>
      run({ id, agentId: "pom", name: "Pom", task, status: "done", startedAt: NOW - minutes * minute });
    const [newest, restricted, oldest] = [at("n", "Newest task", 1),
      { ...at("r", "Guard the nest", 20), agentId: "bird", name: "Bird" }, at("o", "Older task", 30)];
    const counts = { conversations: 0, agents: 0 };
    runsResponse = (query) => query.get("before")
      ? { access: "bird,pom", counts, items: [restricted], next: "p3" } : { access: "bird,pom", counts, items: [newest], next: "p2" };
    mount("/agent-conversations?view=runs");
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).toContain("Guard the nest"));
    // No event and no live run: only the next page tells that Bird is gone.
    runsResponse = (query) => query.get("before")
      ? { access: "pom", counts, items: [oldest] } : { access: "pom", counts, items: [newest], next: "p2" };
    fireEvent.click(title("Load more"));
    await waitFor(() => expect(text(table())).not.toContain("Guard the nest"));
    await waitFor(() => expect(text(table())).toContain("Older task"));
    expect(text(table())).toContain("Newest task");
  });

  it("starts a read of several pages again when the access changes between them", async () => {
    listResponse = () => ({ access: "bird,pom", running: [], counts: { conversations: 0, agents: 0 }, items: [brief()], next: "old" });
    mount();
    await waitFor(() => title("Morning brief"));
    const newer = (id: string, name: string, minutes: number) => ({ ...review(), id, title: name, endedAt: NOW - minutes * minute });
    let revoked = false;
    listResponse = (query) => {
      if (query.get("before")) {
        revoked = true;
        return { access: "pom", running: [], counts: { conversations: 0, agents: 0 }, items: [brief()] };
      }
      return { access: revoked ? "pom" : "bird,pom", running: [], counts: { conversations: 0, agents: 0 }, next: "n2",
        items: [revoked ? newer("n2", "Still visible", 2) : newer("n1", "Now hidden", 1)] };
    };
    changed();
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => title("Still visible"));
    expect(queryByRole(container, "button", { name: "Now hidden" })).toBeNull();
  });

  it("reads new pages until they reach the loaded ones after many runs ended", async () => {
    listResponse = () => ({ running: [], items: [brief()], next: "old" });
    mount();
    await waitFor(() => title("Morning brief"));
    const newer = (id: string, name: string, minutes: number) => ({ ...review(), id, title: name, endedAt: NOW - minutes * minute });
    listResponse = (query) => query.get("before") === "n2"
      ? { running: [], items: [newer("n2", "Second new one", 2), brief()], next: "n3" }
      : { running: [], items: [newer("n1", "First new one", 1)], next: "n2" };
    changed();
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => title("Second new one"));
    title("First new one");
    title("Morning brief");
  });

  it("disables Load more until the loaded pages answer the filter", async () => {
    listResponse = () => ({ running: [], items: [review()], next: "p2" });
    mount();
    await waitFor(() => title("Load more"));
    const answer = fetch;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("q=crash") ? new Promise<Response>(() => {}) : answer(input, init)));
    type("crash");
    await vi.advanceTimersByTimeAsync(300);
    expect((title("Load more") as HTMLButtonElement).disabled).toBe(true);
  });

  it("returns the focus to the title when the last live run ends", async () => {
    mount();
    await loaded();
    treeRow(/Fix ALG-898/).focus();
    const ended = { ...rooms(), endedAt: NOW, runs: rooms().runs.map((item) => ({ ...item, status: "done" as const, endedAt: NOW })) };
    listResponse = () => ({ running: [], items: [ended, review()] });
    changed();
    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(() => expect(document.activeElement).toBe(title("Get Rooms ready to launch")));
  });

  it("drops a search that still waits when Back changes the address", async () => {
    mount();
    await loaded();
    fireEvent.click(getByRole(container, "radio", { name: "All runs" }));
    await waitFor(() => table());
    type("crash");
    history.back();
    await waitFor(() => expect(location.search).toBe(""));
    await vi.advanceTimersByTimeAsync(500);
    expect(location.search).toBe("");
    expect(search().value).toBe("");
  });

  it("reports a failed Load more", async () => {
    listResponse = (query) => query.get("before") ? 500 : { running: [], items: [review()], next: "p2" };
    mount();
    await waitFor(() => title("Load more"));
    fireEvent.click(title("Load more"));
    await waitFor(() => getByText(container, "Couldn’t load more. Try again."));
    title("Weekly portfolio review");
  });

  it("reads every 5 seconds while something is live", async () => {
    mount();
    await loaded();
    const before = requests.length;
    await vi.advanceTimersByTimeAsync(5100);
    expect(requests.length).toBe(before + 1);
  });
});

describe("Conversations from a job or a webhook", () => {
  const source = { run: "job:brief:1", name: "Morning brief", kind: "job" as const, schedule: { cron: "15 10 * * 1-5", tz: "Europe/Paris" } };
  const fromSource = (value: NonNullable<AgentConversation["origin"]["source"]>) => {
    const base = rooms();
    const sourced = { ...base, origin: { ...base.origin, source: value }, runs: base.runs.map((item) => item.origin.kind === "chat" ? { ...item, origin: { ...item.origin, source: value } } : item) };
    listResponse = () => ({ running: [sourced], items: [] });
    return sourced;
  };

  it("names the schedule as a link to the run page, and no person", async () => {
    fromSource(source);
    mount();
    await loaded();
    const link = within(entry("Get Rooms ready to launch")).getByRole("link", { name: /^Schedule · Weekdays at / });
    expect(link.getAttribute("href")).toBe("/chat/iris?run=job%3Abrief%3A1");
    expect(text(entry("Get Rooms ready to launch"))).not.toContain("Thinh in");
  });

  it("names the webhook, also for a team run, and a click on it does not open the entry", async () => {
    fromSource({ run: "webhook:deploy-failed:d1", name: "deploy-failed", kind: "webhook", team: true });
    mount();
    await loaded();
    fireEvent.click(within(entry("Get Rooms ready to launch")).getByRole("link", { name: "Webhook · deploy-failed" }), { button: 0 });
    expect(queryByRole(container, "region", { name: /run$/ })).toBeNull();
  });
});

describe("Room conversations", () => {
  const origin = { agentId: "pom", name: "Pom", room: { id: "launch", name: "Launch review" }, user: { name: "Thinh Dinh" } };
  const roomRun = run({ id: "jony1", conversationId: "c9", agentId: "jony", name: "Jony", callerAgentId: "pom", callerName: "Pom",
    origin: { kind: "room", agentId: "pom", roomId: "launch", room: "Launch review", request: "Is the fix ready?", user: { name: "Thinh Dinh" } } });
  const inRoom = (id: string, patch: Partial<AgentConversation["origin"]> = {}) => conversation({
    id, title: `Conversation ${id}`, runs: [{ ...roomRun, id: id === "c9" ? "jony1" : id }], origin: { ...origin, ...patch } });

  it("names the member, the room and the thread as the origin", async () => {
    listResponse = () => ({ running: [inRoom("c9"),
      inRoom("c10", { room: { id: "launch", name: "Launch review", threadId: "th_1", thread: "Picker colors" } }),
      inRoom("c11", { user: undefined })], items: [] });
    mount();
    await waitFor(() => title("Conversation c9"));
    expect(text(entry("Conversation c9"))).toContain("Thinh in # Launch review·");
    expect(text(entry("Conversation c10"))).toContain("Thinh in # Launch review · Picker colors·");
    expect(text(entry("Conversation c11"))).toContain("Someone in # Launch review·");
  });

  it("links a room conversation and its runs to the conversation page", async () => {
    listResponse = () => ({ running: [inRoom("c9")], items: [] });
    mount();
    await waitFor(() => title("Conversation c9"));
    expect(title("Conversation c9").getAttribute("href")).toBe("/agent-conversations/c9");
    expect([...entry("Conversation c9").querySelectorAll("a")].map((link) => link.getAttribute("href")))
      .toContain("/agent-conversations/c9?run=jony1");
  });
});

// ALG-1157: the approved seam is component tests on the rendered page with a mocked API (issue "Testing Decisions").
describe("Conversations of linked gateways", () => {
  const ago = (minutes: number) => NOW - minutes * minute;
  const ended = (id: string, name: string, minutes: number, patch: Partial<AgentConversation> = {}) => conversation({
    id, title: name, startedAt: ago(minutes + 5), endedAt: ago(minutes), runs: [], ...patch,
  });
  const pomAsked = (minutes = 30) => ended("m1", "Plan the offsite", minutes,
    { origin: { agentId: "pom@Mac-Studio", name: "Pom", place: "Main" } });
  const liveOnStudio = () => conversation({ id: "m2", title: "Sync the roadmap", origin: { agentId: "pom@Mac-Studio", name: "Pom", place: "Main" },
    runs: [run({ id: "g1", conversationId: "m2", agentId: "grug@Mac-Studio", name: "Grug", gateway: "Mac-Studio" })] });
  const titles = () => [...container.querySelectorAll("article h3")].map(text);
  const note = () => queryByText(container, /Couldn’t load conversations from Mac-Studio\./);
  beforeEach(() => { links = ["Mac-Studio"]; });

  it("shows the local list at once, and adds the entries of a gateway that answers late in one order", async () => {
    let answer!: (body: object) => void;
    remoteResponse = () => new Promise((resolve) => { answer = resolve; });
    mount();
    await loaded();
    expect(titles()).toEqual(["Get Rooms ready to launch", "Weekly portfolio review", "Morning brief"]);
    await waitFor(() => expect(requests.some((path) => path.includes("Mac-Studio"))).toBe(true));
    answer({ running: [], items: [pomAsked()] });
    await waitFor(() => expect(titles()).toEqual(["Get Rooms ready to launch", "Plan the offsite", "Weekly portfolio review", "Morning brief"]));
    expect(requests).toContain("/api/relay/gateways/Mac-Studio/api/agent-conversations?started=here");
    expect(title("Plan the offsite").getAttribute("href")).toBe("/agent-conversations/m1?gateway=Mac-Studio");
    expect(text(entry("Plan the offsite"))).toContain("Thinh in Pom · Main");
  });

  it("replaces the local part with the whole conversation", async () => {
    remoteResponse = () => ({ running: [], items: [ended("c2", "Whole review", 92)] });
    mount();
    await loaded();
    await waitFor(() => expect(titles()).toEqual(["Get Rooms ready to launch", "Whole review", "Morning brief"]));
  });

  it("counts each running conversation and agent once", async () => {
    listResponse = () => ({ running: [rooms()], items: [], live: ["c1"],
      agents: [{ agentId: "lode", name: "Lode", working: true }] });
    remoteResponse = () => ({ running: [], items: [], live: ["c1", "m2"], agents: [
      { agentId: "lode", name: "Lode", working: true }, { agentId: "lode@Mac-Studio", name: "Lode", gateway: "Mac-Studio", working: true },
    ] });
    mount();
    await loaded();
    await waitFor(() => getByText(container, "2 conversations running · 2 agents working"));
    fireEvent.click(title("Agent: Any agent"));
    expect(getAllByRole(container, "menuitemradio").map(text)).toEqual(["Any agent", "Lode", "Lode@Mac-Studio"]);
  });

  it("says which gateway did not answer, keeps what it loaded, and retries", async () => {
    remoteResponse = () => ({ running: [liveOnStudio()], items: [] });
    mount();
    await loaded();
    await waitFor(() => title("Sync the roadmap"));
    remoteResponse = () => 502;
    await vi.advanceTimersByTimeAsync(5000);
    await waitFor(() => expect(note()).toBeTruthy());
    expect(text(entry("Sync the roadmap"))).toContain("Mac-Studio is offline");
    expect(text(entry("Get Rooms ready to launch"))).not.toContain("offline");
    remoteResponse = () => ({ running: [liveOnStudio()], items: [] });
    fireEvent.click(getByRole(note()!, "button", { name: "Retry" }));
    await waitFor(() => expect(note()).toBeNull());
    expect(text(entry("Sync the roadmap"))).not.toContain("offline");
  });

  it.each([404, 403])("drops the entries without a line when the gateway is not there (%i)", async (status) => {
    remoteResponse = () => ({ running: [liveOnStudio()], items: [] });
    mount();
    await loaded();
    await waitFor(() => title("Sync the roadmap"));
    remoteResponse = () => status;
    await vi.advanceTimersByTimeAsync(5000);
    await waitFor(() => expect(titles()).not.toContain("Sync the roadmap"));
    expect(note()).toBeNull();
  });

  it("shows no ended entry older than the last one of a reader with more pages, and loads that reader more", async () => {
    remoteResponse = (query) => query.get("before") ? { running: [], items: [ended("m3", "Old notes", 3000)] }
      : { running: [], items: [pomAsked()], next: "page2" };
    mount();
    await loaded();
    await waitFor(() => title("Plan the offsite"));
    expect(titles()).toEqual(["Get Rooms ready to launch", "Plan the offsite"]);
    fireEvent.click(getByRole(container, "button", { name: "Load more" }));
    await waitFor(() => expect(titles()).toEqual(
      ["Get Rooms ready to launch", "Plan the offsite", "Weekly portfolio review", "Old notes", "Morning brief"]));
    expect(requests).toContain("/api/relay/gateways/Mac-Studio/api/agent-conversations?before=page2&started=here");
  });

  it("holds the empty text until each gateway answered", async () => {
    listResponse = () => ({ running: [], items: [] });
    let answer!: (body: number) => void;
    remoteResponse = () => new Promise((resolve) => { answer = resolve; });
    runsResponse = () => ({ items: [] });
    mount("/agent-conversations?view=runs");
    await waitFor(() => expect(requests).toContain("/api/relay/gateways/Mac-Studio/api/agent-conversations/runs?started=here"));
    expect(queryByText(container, "No runs yet.")).toBeNull();
    answer(502);
    await waitFor(() => expect(note()).toBeTruthy());
    await waitFor(() => getByText(container, "No runs yet."));
  });

  it("says which gateway did not answer a Load more, and shows the older local entries", async () => {
    remoteResponse = (query) => query.get("before") ? 502 : { running: [], items: [pomAsked()], next: "page2" };
    mount();
    await loaded();
    await waitFor(() => title("Plan the offsite"));
    fireEvent.click(getByRole(container, "button", { name: "Load more" }));
    await waitFor(() => expect(note()).toBeTruthy());
    expect(titles()).toEqual(["Get Rooms ready to launch", "Plan the offsite", "Weekly portfolio review", "Morning brief"]);
  });

  it("does not bring the entries back when an older read ends after the gateway is gone", async () => {
    const page = { running: [liveOnStudio()], items: [pomAsked()], next: "page2" };
    remoteResponse = () => page;
    mount();
    await loaded();
    await waitFor(() => title("Sync the roadmap"));
    let late!: (body: object) => void;
    remoteResponse = (query) => query.get("before") ? 404 : new Promise((resolve) => { late = resolve; });
    await vi.advanceTimersByTimeAsync(5000);
    fireEvent.click(getByRole(container, "button", { name: "Load more" }));
    await waitFor(() => expect(titles()).not.toContain("Sync the roadmap"));
    late(page);
    await vi.advanceTimersByTimeAsync(100);
    expect(titles()).not.toContain("Sync the roadmap");
  });

  it("treats a gateway that sends no live field as not there", async () => {
    remoteResponse = () => ({ live: undefined, running: [liveOnStudio()], items: [] });
    mount("/agent-conversations?view=conversations");
    await loaded();
    await waitFor(() => expect(requests.some((path) => path.includes("Mac-Studio"))).toBe(true));
    await vi.advanceTimersByTimeAsync(100);
    expect(titles()).not.toContain("Sync the roadmap");
    expect(note()).toBeNull();
  });
});

describe("while Agent Conversations is off", () => {
  const line = () => queryByText(container, /Agents can't ask each other right now\./);
  const link = () => queryByRole(container, "link", { name: "Turn it on in Features" });
  afterEach(() => resetCapabilitiesForTests());

  it.each([
    ["a single user", { multiUser: false }, "/settings/features"],
    ["a superadmin", { multiUser: true, user: { id: "u1", role: "superadmin" } }, "/settings/admin/features"],
    ["an admin", { multiUser: true, user: { id: "u1", role: "admin" } }, null],
    ["a member", { multiUser: true, user: { id: "u1", role: "user" } }, null],
  ] as const)("shows the history under one line, with a link only for %s who can change it", async (_who, capabilities, href) => {
    setCapabilitiesForTests(capabilities);
    mount();
    await waitFor(() => getByText(container, "Weekly portfolio review"));
    expect(line()).toBeTruthy();
    expect(link()?.getAttribute("href") ?? null).toBe(href);
  });

  it("has no line while the feature is on, or before the capabilities are read", async () => {
    mount();
    await waitFor(() => getByText(container, "Weekly portfolio review"));
    expect(line()).toBeNull();
    setCapabilitiesForTests({ extensions: { agentConversations: true } });
    expect(line()).toBeNull();
  });
});
