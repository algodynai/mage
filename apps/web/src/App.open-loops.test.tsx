// @vitest-environment jsdom
import { toArrangement } from "./test-arrangement";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { roomMentions } from "@mage/shared/room-mentions";
import { saveDurableMode } from "./api/durable-mode";
import { forgetGatewayList } from "./api/gateway";
import App from "./App";
import { forgetOutbox } from "./pages/open-loops/outbox";
import { resetCapabilitiesForTests } from "./lib/capabilities";
import { dismissToastForTests } from "./lib/toast";

// A signed-in user of a multi-user gateway.
vi.mock("./auth/client", async (original) => ({
  ...await original<typeof import("./auth/client")>(),
  useSession: () => () => ({ isPending: false, data: { user: { id: "u1", name: "Sam", approved: true } } }),
}));

let root: HTMLElement;
let dispose: (() => void) | undefined;
const now = Date.now();
const min = 60_000;
const orla = { id: "orla", name: "Orla" };
const bram = { id: "bram", name: "Bram" };
const main = { id: "i-main", type: "reply", status: "new", agent: orla, place: { kind: "main" },
  text: "Twelve crates.", at: now - 12 * min, href: "/chat/orla" };
const roomReply = { id: "i-room", type: "reply", status: "new", agent: bram,
  place: { kind: "room-thread", room: { id: "orchard", name: "Orchard" }, thread: { id: "th_1", title: "Crate sizes" } },
  text: "Use the large crates.", at: now - 60 * min, href: "/rooms/orchard?thread=th_1" };
const run = { id: "i-run", type: "run", status: "working", agent: bram, place: { kind: "main" },
  text: "Count the jars", at: now - 2 * min, href: "/chat/bram" };
const quiet = { id: "i-quiet", type: "thread", status: "quiet", agent: orla,
  place: { kind: "thread", thread: { id: "th_2", title: "Ladder repair" } },
  text: "Ladder repair", at: now - 49 * 24 * 60 * min, href: "/chat/orla?thread=th_2" };
/** The same thread with a reply that I did not read: it has a row. */
const ladder = { ...quiet, type: "reply", status: "new" };

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  constructor() { sockets.push(this); }
  send() {}
  close() { this.readyState = 3; }
}
const activityFrame = () => sockets.forEach((socket) =>
  socket.onmessage?.({ data: JSON.stringify({ type: "agent_activity", agentId: "orla" }) }));

type Call = { url: string; body: unknown };
let items: unknown[];
let listStatus: number;
let writes: Call[];
let durable: boolean;
let impersonating: boolean;
let multiUser: boolean;
let questionCheck: boolean;
let waiting: boolean;
let sockets: Socket[];
let exchanges: Record<string, object>;

function routes(handler?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PUT") writes.push({ url, body: JSON.parse(String(init.body)) });
    const custom = handler?.(url, init);
    if (custom) return custom;
    if (url === "/api/capabilities") return Response.json({ multiUser, extensions: {}, agents: [], version: 2,
      ...(multiUser && { user: { id: "u1", name: "Sam", email: "sam@example.test", role: "user", approved: true } }) });
    if (url.startsWith("/api/auth/get-session")) return Response.json({ session: { id: "s1" }, user: { id: "u1", approved: true } });
    if (url === "/api/me/durable-mode") return Response.json({ enabled: durable });
    if (url === "/api/me/sidebar-arrangement") return Response.json(toArrangement({ agentIds: [] }));
    if (url === "/api/me/agent-activity") return Response.json({ agents: {}, waiting });
    if (url === "/api/impersonation/status") return Response.json(impersonating
      ? { active: true, target: { id: "u2", name: "Robin" } } : { active: false });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (url === "/api/rooms") return Response.json({ items: [] });
    if (url === "/api/me/open-loops") return listStatus === 200 ? Response.json({ items, questionCheck }) : Response.json({ error: "no" }, { status: listStatus });
    if (url.startsWith("/api/me/open-loops/exchange?id=")) return Response.json(exchanges[url.split("=")[1]!] ?? {});
    if (init?.method === "PUT") return Response.json({ ok: true });
    return Response.json([]);
  }));
}

function start(url = "/open-loops") {
  history.replaceState({}, "", url);
  dispose = render(() => <App />, root);
  return within(root);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetGatewayList();
  forgetOutbox();
  dismissToastForTests();
  items = [main, roomReply, run, quiet];
  listStatus = 200;
  writes = [];
  durable = true;
  impersonating = false;
  multiUser = false;
  exchanges = {};
  questionCheck = true;
  waiting = false;
  sockets = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  dispose?.();
  root.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// The row ages count from `now`: a slow run must not add a minute to them.
function atNow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
}

// The circle and the dot of a row have a name and no text. "Unread" has its own tests.
const rows = (section: HTMLElement) => within(section).getAllByRole("button")
  .map((button) => button.textContent!.replace(/Unread$/, "")).filter(Boolean);

it("lists the new replies and the working agents, no quiet item, from a rail entry above Chats", async () => {
  atNow();
  routes();
  const page = start();
  await page.findByText("No agent is waiting for you.");
  const links = within(page.getByRole("navigation", { name: "Primary" })).getAllByRole("link");
  expect(links.slice(0, 2).map((link) => link.getAttribute("aria-label"))).toEqual(["Open loops", "Chats"]);
  expect(links[0]!.getAttribute("aria-current")).toBe("page");
  expect(document.title).toMatch(/Open loops — /);
  expect(rows(page.getByRole("region", { name: "New replies 2" }))).toEqual([
    "Twelve crates.Orla12 min",
    "Use the large crates.Bram inOrchardCrate sizes1 h",
  ]);
  const working = page.getByRole("button", { name: "Bram is working" });
  expect(working.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(working);
  expect(page.getByText("Count the jars").parentElement!.textContent).toBe("Count the jarsBram,Main");
  expect(page.queryByText("Still open")).toBeNull();
  expect(page.queryByText("Ladder repair")).toBeNull();
});

it("says that nothing is new, and names each working agent once", async () => {
  items = [run, { ...run, id: "i-run-2" }, { ...run, id: "i-run-3", agent: orla }];
  routes();
  const page = start();
  await page.findByText("No agent is waiting for you.");
  expect(page.queryByRole("region", { name: /New replies/ })).toBeNull();
  expect(page.getByRole("button", { name: "Bram and Orla are working" })).toBeTruthy();
  expect(page.queryByRole("button", { name: /Still open/ })).toBeNull();
});

it("offers to try again after a failed first read, and has no rail entry without continuous sessions", async () => {
  listStatus = 500;
  routes();
  const page = start();
  const again = await page.findByRole("button", { name: "Try again" });
  listStatus = 200;
  fireEvent.click(again);
  await page.findByRole("region", { name: "New replies 2" });
});

const exchange = (text: string, at: number, mark = at) => ({
  request: { author: "You", self: true, text: "How many crates?", at: at - min }, reply: { text, at }, mark,
});
const listRead = () => window.dispatchEvent(new Event("room-activity"));
const agentMarks = () => writes.filter((call) => call.url === "/api/me/agent-read").map((call) => call.body);

it("opens a reply row in place, marks only that conversation and keeps the row until it closes", async () => {
  atNow();
  exchanges["i-main"] = exchange("Twelve crates:\n\n- pears", main.at);
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Twelve crates/ });
  row.focus();
  fireEvent.click(row);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  await page.findByText("pears");
  expect(page.getByText("How many crates?")).toBeTruthy();
  expect(page.getByText("You")).toBeTruthy();
  expect(page.getByRole("link", { name: "Open chat" }).getAttribute("href")).toBe("/chat/orla");
  expect(row.textContent).toBe("OrlaMain12 min");
  await waitFor(() => expect(agentMarks()).toEqual([{ agentId: "orla", thread: null, seenAt: main.at }]));

  // The server no longer lists the reply. The open row stays, and counts.
  items = [{ ...roomReply, text: "Use the small crates." }, run, quiet];
  listRead();
  await page.findByText("Use the small crates.");
  expect(row.isConnected).toBe(true);
  expect(page.getByRole("region", { name: "New replies 2" })).toBeTruthy();
  expect(document.activeElement).toBe(box());

  fireEvent.click(row);
  await page.findByRole("region", { name: "New replies 1" });
  expect(page.queryByRole("button", { name: /^Twelve crates/ })).toBeNull();
  expect(document.activeElement).toBe(page.getByRole("button", { name: /^Use the small crates/ }));
});

it("marks a room thread when another row opens, and the quiet thread has no row", async () => {
  exchanges["i-room"] = exchange("Use the large crates.", roomReply.at, 7);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Use the large crates/ }));
  await waitFor(() => expect(writes).toContainEqual({ url: "/api/rooms/orchard/threads/th_1/read", body: { seq: 7 } }));
  expect(page.getByRole("link", { name: "Open thread" }).getAttribute("href")).toBe("/rooms/orchard?thread=th_1");
  items = [main, run, quiet, { ...roomReply, type: "thread", status: "quiet", text: "Crate sizes" }];
  listRead();
  fireEvent.click(page.getByRole("button", { name: /^Twelve crates/ }));
  await page.findByRole("region", { name: "New replies 1" });
  await waitFor(() => expect(page.queryByText("Crate sizes")).toBeNull());
  expect(writes.filter((call) => call.url.startsWith("/api/rooms/orchard"))).toHaveLength(1);
});

it("loads and marks a newer reply that lands in the open row", async () => {
  exchanges["i-main"] = exchange("Twelve crates.", main.at);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await waitFor(() => expect(agentMarks()).toHaveLength(1));
  exchanges["i-main"] = exchange("Thirteen, one was behind the door.", now - min);
  items = [{ ...main, text: "Thirteen.", at: now - min }, roomReply, run, quiet];
  listRead();
  await page.findByText("Thirteen, one was behind the door.");
  await waitFor(() => expect(agentMarks().at(-1)).toEqual({ agentId: "orla", thread: null, seenAt: now - min }));
});

it("sends the mark of a hidden page only when the page is visible", async () => {
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await page.findByText("Twelve crates, all dry.");
  expect(writes).toEqual([]);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() => expect(agentMarks()).toHaveLength(1));
});

it("marks nothing in an impersonated session", async () => {
  impersonating = true;
  multiUser = true;
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Twelve crates/ });
  fireEvent.click(row);
  await page.findByText("Twelve crates, all dry.");
  fireEvent.click(row);
  expect(page.getByRole("region", { name: "New replies 2" })).toBeTruthy();
  expect(writes).toEqual([]);
});

it.each([["fails", 500], ["answers that there is none", 200]])("in a multi-user gateway, marks only after the impersonation check %s", async (_name, status) => {
  multiUser = true;
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  routes((url) => url === "/api/impersonation/status" ? Response.json({ active: false }, { status }) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await page.findByText("Twelve crates, all dry.");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(agentMarks()).toHaveLength(status === 200 ? 1 : 0);
});

it("turns the sidebar mark off for the newest reply of an agent", async () => {
  // The reply started before it finished: the agent mark uses the start time.
  exchanges["i-main"] = exchange("Twelve crates.", main.at);
  routes((url) => url === "/api/me/agent-activity" ? Response.json({ agents: { orla: {
    running: false, excerpt: "Twelve crates.", unread: true, lastResponseAt: main.at - 5000, lastResponseThread: null,
    replies: { main: main.at, threads: {} }, replyStarts: { main: main.at - 5000, threads: {} },
  } } }) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await waitFor(() => expect(agentMarks()).toEqual([
    { agentId: "orla", thread: null, seenAt: main.at },
    { agentId: "orla", seenAt: main.at - 5000 },
  ]));
});

it("keeps the last list when a read fails, and offers to try a failed exchange again", async () => {
  let fails = true;
  routes((url) => url.startsWith("/api/me/open-loops/exchange")
    ? fails ? Response.json({}, { status: 500 }) : Response.json(exchange("Twelve crates, all dry.", main.at))
    : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  const again = await page.findByRole("button", { name: "Try again" });
  expect(page.getByRole("link", { name: "Open chat" })).toBeTruthy();
  fails = false;
  fireEvent.click(again);
  await page.findByText("Twelve crates, all dry.");
  let reads = 0;
  routes((url) => url === "/api/me/open-loops" ? (reads++, Response.json({}, { status: 500 })) : undefined);
  listRead();
  await waitFor(() => expect(reads).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(page.getByRole("region", { name: "New replies 2" })).toBeTruthy();
});

// Monday, 4 January 2027, at noon.
const monday = new Date(2027, 0, 4, 12).getTime();
function atMonday() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(monday);
}
const question = (n: number, age: number, due?: string) => ({ id: "q_" + n, type: "question", status: "waiting", read: false,
  agent: orla, place: { kind: "main" }, text: `Question ${n}?`, at: monday - age, href: "/chat/orla", ...(due && { due }) });
const day = 24 * 60 * min;

it("shows ten questions in the server order with their due labels, and the rest on request", async () => {
  atMonday();
  const dues = ["2027-01-01", "2027-01-04", "2027-01-05", "2027-01-07", "2027-01-10", "2027-01-11"];
  items = [...dues.map((due, i) => question(i + 1, day, due)),
    ...[7, 8, 9, 10, 11, 12].map((n) => question(n, (20 - n) * day)), main];
  routes();
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 12" });
  expect(page.getByText("12 items wait for your answer. 1 is due Jan 1.")).toBeTruthy();
  expect(within(section).getByText("Due first, then longest wait")).toBeTruthy();
  expect(rows(section)).toEqual([
    "Question 1?OrlaDue Jan 1", "Question 2?OrlaDue today", "Question 3?OrlaDue tomorrow",
    "Question 4?OrlaDue Thursday", "Question 5?OrlaDue Sunday", "Question 6?OrlaDue Jan 11",
    "Question 7?Orla13 d", "Question 8?Orla12 d", "Question 9?Orla11 d", "Question 10?Orla10 d",
    "Show 2 more",
  ]);
  expect(page.getAllByRole("region")[0]).toBe(section);
  expect(within(page.getByRole("region", { name: "New replies 1" })).getByText("Nothing to answer")).toBeTruthy();
  fireEvent.click(within(section).getByRole("button", { name: "Show 2 more" }));
  expect(rows(section).slice(10)).toEqual(["Question 11?Orla9 d", "Question 12?Orla8 d"]);
  expect(document.activeElement?.textContent).toBe("Question 11?Orla9 dUnread");
});

it.each([
  ["two questions of the earliest due date", [question(1, day, "2027-01-07"), question(2, day, "2027-01-07"),
    question(3, day, "2027-01-08")], "3 items wait for your answer. 2 are due Thursday."],
  ["one question with a due date", [question(1, day, "2027-01-05")], "1 item waits for your answer. 1 is due tomorrow."],
  ["the longest wait", [question(1, 10 * day), question(2, day), question(3, min)],
    "3 items wait for your answer, the oldest for 10 days."],
  ["a wait in minutes", [question(1, 59 * min)], "1 item waits for your answer, the oldest for 59 minutes."],
  ["a wait of one hour", [question(1, 90 * min)], "1 item waits for your answer, the oldest for 1 hour."],
  ["a question of a few seconds", [question(1, 30_000)], "1 item waits for your answer."],
])("counts in the header %s", async (_name, list, line) => {
  atMonday();
  items = list;
  routes();
  const page = start();
  expect(await page.findByText(line)).toBeTruthy();
});

it("says that question detection is off, below the count of new replies", async () => {
  questionCheck = false;
  routes();
  const page = start();
  await page.findByText("2 new replies.");
  expect(page.getByText("Question detection is off. Set a maintenance model in the gateway config to turn it on.")).toBeTruthy();
  expect(page.queryByText("Nothing to answer")).toBeNull();
  expect(page.queryByRole("region", { name: /Waiting for you/ })).toBeNull();
});

it("shows the question while its exchange loads and after, marks it and keeps the row after it closes", async () => {
  atNow();
  atMonday();
  const asked = question(1, 12 * min);
  items = [asked];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  routes((url) => url.startsWith("/api/me/open-loops/exchange")
    ? held.then(() => Response.json(exchange("I counted the crates.", asked.at))) : undefined);
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1/ });
  fireEvent.click(row);
  expect(row.textContent).toBe("OrlaMain12 min");
  const item = row.closest("li")!;
  expect(within(item).getByText("Question 1?")).toBeTruthy();
  release();
  await page.findByText("I counted the crates.");
  expect(item.textContent).toMatch(/How many crates\?.*I counted the crates\..*Question 1\?.*Open chat/s);
  await waitFor(() => expect(agentMarks()).toEqual([{ agentId: "orla", thread: null, seenAt: asked.at }]));
  fireEvent.click(row);
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(row.textContent).toBe("Question 1?Orla12 min");

  // The answer arrives while the row is open: the row stays until it closes.
  fireEvent.click(row);
  items = [];
  listRead();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(row.isConnected).toBe(true);
  expect(page.getByText("1 item waits for your answer, nothing unread.")).toBeTruthy();
  fireEvent.click(row);
  expect(row.isConnected).toBe(false);
  expect(page.getByText("No agent is waiting for you.")).toBeTruthy();
  expect(page.queryByRole("region", { name: /Waiting for you/ })).toBeNull();
});

it("shows the new exchange when the agent asks the open question again", async () => {
  atMonday();
  const asked = question(1, 12 * min);
  items = [asked];
  exchanges["q_1"] = exchange("I counted the crates.", asked.at);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1/ }));
  await page.findByText("I counted the crates.");
  // The server keeps the ID and the first time of the question.
  exchanges["q_1"] = exchange("I counted them again.", monday - min);
  listRead();
  await page.findByText("I counted them again.");
  listRead();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(agentMarks()).toEqual([asked.at, monday - min].map((seenAt) => ({ agentId: "orla", thread: null, seenAt })));
});

it("reads the exchange of an open question one request at a time, also when the list reads are faster", async () => {
  atMonday();
  const asked = question(1, 12 * min);
  items = [asked];
  const pending: ((text: string) => void)[] = [];
  let lists = 0;
  routes((url) => {
    if (url === "/api/me/open-loops") lists++;
    return url.startsWith("/api/me/open-loops/exchange") ? new Promise<Response>((resolve) =>
      pending.push((text) => resolve(Response.json(exchange(text, asked.at))))) : undefined;
  });
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1/ }));
  pending[0]!("First count.");
  await page.findByText("First count.");
  // The mark of the first exchange reads the list, and that read starts the next exchange read.
  await waitFor(() => expect(pending).toHaveLength(2));
  for (let read = 0; read < 2; read++) {
    const before = lists;
    listRead();
    await waitFor(() => expect(lists).toBeGreaterThan(before));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(pending).toHaveLength(2);
  // The slow answer still shows, and one more read follows for the list reads in between.
  pending[1]!("Second count.");
  await page.findByText("Second count.");
  await waitFor(() => expect(pending).toHaveLength(3));
});

it("waits for the read that already runs when the user tries a failed exchange again", async () => {
  atMonday();
  const asked = question(1, 12 * min);
  items = [asked];
  const pending: ((response: Response) => void)[] = [];
  routes((url) => url.startsWith("/api/me/open-loops/exchange")
    ? new Promise<Response>((resolve) => pending.push(resolve)) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1/ }));
  pending[0]!(Response.json({}, { status: 500 }));
  const again = await page.findByRole("button", { name: "Try again" });
  listRead();
  await waitFor(() => expect(pending).toHaveLength(2));
  fireEvent.click(again);
  expect(pending).toHaveLength(2);
  pending[1]!(Response.json(exchange("I counted the crates.", asked.at)));
  await page.findByText("I counted the crates.");
});

it("moves the focus to the first hidden question, also when the open row is below it", async () => {
  atMonday();
  const questions = Array.from({ length: 12 }, (_, i) => question(i + 1, (20 - i) * day));
  items = questions.slice(0, 11);
  const closed = { id: "q_12", type: "question", agent: orla, place: { kind: "main" }, text: "Question 12?",
    href: "/chat/orla", closed: { at: monday - day, by: "agent", unanswered: true } };
  let open = false;
  routes((url) => {
    if (url === "/api/me/open-loops/handled") { open = true; items = questions; }
    return url === "/api/me/open-loops" ? Response.json({ items, closed: open ? [] : [closed], questionCheck }) : undefined;
  });
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Closed by agents/ }));
  // The reopened row arrives late in the visit: it opens at the end of the section.
  fireEvent.click(page.getByRole("button", { name: "Reopen: Question 12?" }));
  fireEvent.click(await page.findByRole("button", { name: "Show 1 more" }));
  expect(document.activeElement?.textContent).toMatch(/^Question 11\?/);
});

it("marks the rail on another page while a question waits", async () => {
  routes();
  const page = start("/settings/general");
  const rail = within(await page.findByRole("navigation", { name: "Primary" }));
  const link = await rail.findByRole("link", { name: "Open loops" });
  await waitFor(() => expect(sockets.some((socket) => socket.onmessage)).toBe(true));
  waiting = true;
  activityFrame();
  await waitFor(() => expect(link.getAttribute("aria-label")).toBe("Open loops, unread"));
  expect(within(link).getByRole("img", { name: "Unread" })).toBeTruthy();
  waiting = false;
  activityFrame();
  await waitFor(() => expect(link.getAttribute("aria-label")).toBe("Open loops"));
  expect(within(link).queryByRole("img")).toBeNull();
});

type Thread = { id: string; closed: boolean; generation: number };
type Request = { method: string; url: string; body?: unknown };
let requests: Request[];
/** The writes of a close and of an undo, in order. Read marks are not part of them. */
const changes = () => requests.filter(({ url }) => !url.endsWith("/read") && url !== "/api/me/agent-read");

/** A gateway that drops a handled item and the items of a closed thread from the list. */
function closing(threads: Thread[] = [], fail?: (url: string) => Response | Promise<Response> | undefined) {
  requests = [];
  // As the gateway does: a closed or handled item leaves the list, and Undo puts it back.
  type Stored = { id: string; type: string; place: { thread?: { id: string } } };
  let away: Stored[] = [];
  const takeAway = (match: (item: Stored) => boolean) => {
    away = [...away, ...(items as Stored[]).filter(match)];
    items = (items as Stored[]).filter((item) => !match(item));
  };
  const putBack = (match: (item: Stored) => boolean) => {
    items = [...items, ...away.filter(match)];
    away = away.filter((item) => !match(item));
  };
  routes((url, init) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") requests.push({ method, url,
      ...(init?.body ? { body: typeof init.body === "string" ? JSON.parse(init.body) : init.body } : {}) });
    const failed = fail?.(url);
    if (failed) return failed;
    if (method === "GET" && url.endsWith("/threads")) return Response.json(url.startsWith("/api/rooms/") ? { items: threads } : threads);
    if (url === "/api/me/open-loops/handled") {
      const { id, handled } = requests.at(-1)!.body as { id: string; handled: boolean };
      (handled ? takeAway : putBack)((item) => item.id === id);
      return Response.json({ ok: true });
    }
    const change = /\/threads\/([^/]+)\/(close|reopen)$/.exec(url);
    if (method !== "POST" || !change) return undefined;
    const inThread = (item: Stored) => item.place.thread?.id === change[1];
    if (change[2] === "close") takeAway(inThread);
    // The questions and posted loops of a reopened thread come back only with their handled mark cleared.
    else putBack((item) => inThread(item) && item.type !== "question" && item.type !== "loop");
    return Response.json({});
  });
}

const ask = (n: number) => question(n, (20 - n) * day);
const status = (page: ReturnType<typeof start>) => page.getByRole("status");

it("closes a Main item from its circle, says so, and puts it back with Undo", async () => {
  items = [main, roomReply];
  closing();
  const page = start();
  const circle = await page.findByRole("button", { name: "Mark handled: Twelve crates." });
  circle.focus();
  fireEvent.click(circle);
  await waitFor(() => expect(page.queryByRole("button", { name: /^Twelve crates/ })).toBeNull());
  expect(changes()).toEqual([{ method: "PUT", url: "/api/me/open-loops/handled", body: { id: "i-main", at: main.at, handled: true } }]);
  await waitFor(() => expect(status(page).textContent).toBe("Marked handled"));
  // The close of a row that is not open opens nothing: the focus goes to the next row.
  const next = page.getByRole("button", { name: /^Use the large crates/ });
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(changes().at(-1)).toEqual(
    { method: "PUT", url: "/api/me/open-loops/handled", body: { id: "i-main", at: main.at, handled: false } }));
  expect(await page.findByRole("button", { name: /^Twelve crates/ })).toBeTruthy();
  await waitFor(() => expect(status(page).textContent).toBe("Close undone"));
  expect(page.queryByRole("button", { name: "Undo" })).toBeNull();
});

const thread = { ...main, id: "i-thread", place: { kind: "thread", thread: { id: "th_9", title: "Nursery" } }, text: "Seeds ordered." };
const inThread = (n: number) => ({ ...ask(n), place: thread.place });
const inRoomThread = (n: number) => ({ ...ask(n), place: roomReply.place });
const handledBody = (item: { id: string; at: number }, handled: boolean) =>
  ({ method: "PUT", url: "/api/me/open-loops/handled", body: { id: item.id, at: item.at, handled } });
const press = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });
/** The row has the focus and stays closed. */
const focusedClosed = (button: HTMLElement) => {
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-expanded")).toBe("false");
};
const gone = (page: ReturnType<typeof start>, name: RegExp) =>
  waitFor(() => expect(page.queryAllByRole("button", { name })).toEqual([]));

it.each([
  ["a private thread", "/api/agents/orla/threads", inThread],
  ["a room thread", "/api/rooms/orchard/threads", inRoomThread],
])("closes %s from the open row with all its items, and Undo reopens it", async (_name, path, asked) => {
  atMonday();
  // Twelve questions: the thread has one in view and one behind "Show more".
  const threadId = asked(1).place.thread!.id;
  items = [asked(1), ...[2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(ask), asked(12)];
  closing([{ id: threadId, closed: false, generation: 3 }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  const links = page.getByRole("link", { name: "Open thread" }).parentElement!;
  fireEvent.click(within(links).getByRole("button", { name: "Close thread" }));
  await gone(page, /Question 1\?/);
  expect(page.queryByRole("button", { name: /Question 12\?/ })).toBeNull();
  expect(page.getByRole("region", { name: "Waiting for you 10" })).toBeTruthy();
  await waitFor(() => expect(status(page).textContent).toBe("Thread closed"));
  expect(changes()).toEqual([{ method: "POST", url: `${path}/${threadId}/close`, body: { generation: 3 } }]);
  // The next row of the section takes the focus, and no row opens.
  focusedClosed(row(page, /^Question 2\?/));
  expect(within(root).queryByRole("textbox")).toBeNull();

  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await page.findByRole("region", { name: "Waiting for you 12" });
  expect(changes().slice(1)).toEqual([
    { method: "POST", url: `${path}/${threadId}/reopen`, ...(path.includes("/rooms/") ? {} : { body: {} }) },
    handledBody(asked(1), false), handledBody(asked(12), false),
  ]);
  // The row that was open comes back open.
  const back = page.getAllByRole("button", { name: /^Orla/ })[0]!;
  expect(back.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(back);
});

it("marks a question of a hidden thread as handled, never closes the thread, and undoes that", async () => {
  // A hidden thread is in no thread list.
  const hidden = { ...ask(1), place: { kind: "thread", thread: { id: "th_hidden", title: "Orchard", hidden: true } } };
  const other = { ...ask(2), place: hidden.place };
  items = [hidden, other];
  closing([]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  const links = page.getByRole("link", { name: "Open thread" }).parentElement!;
  expect(within(links).queryByRole("button", { name: "Close thread" })).toBeNull();
  fireEvent.click(within(links).getByRole("button", { name: "Mark handled" }));
  await gone(page, /Question 1\?/);
  await waitFor(() => expect(status(page).textContent).toBe("Marked handled"));
  // Only this question: the other one of the thread stays.
  expect(page.getByRole("button", { name: "Mark handled: Question 2?" })).toBeTruthy();
  expect(changes()).toEqual([handledBody(hidden, true)]);
  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(changes().at(-1)).toEqual(handledBody(hidden, false)));
  expect(await page.findByRole("button", { name: /^Orla.*Question 1\?|^Question 1\?|^OrlaOrchard/ })).toBeTruthy();
});

it.each([
  ["a private thread", thread, "/api/agents/orla/threads"],
  ["a room thread", roomReply, "/api/rooms/orchard/threads"],
])("closes the reply of %s with its circle", async (_name, reply, path) => {
  items = [reply];
  closing([{ id: reply.place.thread!.id, closed: false, generation: 1 }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: `Close thread: ${reply.text}` }));
  await gone(page, /^Close thread/);
  expect(changes()).toEqual([{ method: "POST", url: `${path}/${reply.place.thread!.id}/close`, body: { generation: 1 } }]);
});

it("closes a room item from the action of the open row, and a question of a closed thread stays closed", async () => {
  const room = { ...roomReply, id: "i-hall", place: { kind: "room", room: { id: "orchard", name: "Orchard" } }, text: "Hall is free." };
  const asked = { ...ask(1), place: thread.place };
  items = [asked, room];
  closing([{ id: "th_9", closed: true, generation: 2 }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Hall is free/ }));
  fireEvent.click(within(page.getByRole("link", { name: "Open room" }).parentElement!)
    .getByRole("button", { name: "Mark handled" }));
  await gone(page, /Hall is free/);
  expect(changes()).toEqual([handledBody(room, true)]);
  // Its thread is closed already, so both controls of the question only mark it handled.
  fireEvent.click(page.getByRole("button", { name: /^Question 1\?/ }));
  const links = within((await page.findByRole("link", { name: "Open thread" })).parentElement!);
  await links.findByRole("button", { name: "Mark handled" });
  fireEvent.click(page.getByRole("button", { name: /^Orla/, expanded: true }));
  expect(page.queryByRole("button", { name: "Close thread: Question 1?" })).toBeNull();
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Question 1?" }));
  await gone(page, /Question 1\?/);
  expect(changes().at(-1)).toEqual(handledBody(asked, true));
  await waitFor(() => expect(status(page).textContent).toBe("Marked handled"));
  // Only the last close can be undone, and the thread stays closed.
  press("z", { metaKey: true });
  await page.findByRole("button", { name: /^Question 1\?/ });
  expect(changes().slice(2)).toEqual([handledBody(asked, false)]);
  expect(page.queryByRole("button", { name: /Hall is free/ })).toBeNull();
});

it("names a question of a closed thread when the threads of another chat cannot be read", async () => {
  items = [{ ...ask(1), place: thread.place }, { ...ask(2), place: roomReply.place }];
  closing([{ id: "th_9", closed: true, generation: 2 }],
    (url) => url === "/api/rooms/orchard/threads" ? new Response("", { status: 500 }) : undefined);
  const page = start();
  await page.findByRole("button", { name: "Mark handled: Question 1?" });
  expect(page.getByRole("button", { name: "Close thread: Question 2?" })).toBeTruthy();
});

it("keeps the name of an open row of a closed thread when the list drops it", async () => {
  items = [{ ...ask(1), place: thread.place }, main];
  closing([{ id: "th_9", closed: true, generation: 2 }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  await page.findByRole("button", { name: "Mark handled: Question 1?" });
  items = [{ ...main, at: now, text: "Thirteen crates." }];
  listRead();
  await page.findByRole("button", { name: /^Thirteen crates/ });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(page.getByRole("button", { name: "Mark handled: Question 1?" })).toBeTruthy();
});

it("moves with J and K over all sections, closes with E, collapses with Escape and undoes with Control Z", async () => {
  items = [ask(1), ask(2), main];
  closing();
  const page = start();
  const first = await page.findByRole("button", { name: /^Question 1\?/ });
  const second = page.getByRole("button", { name: /^Question 2\?/ });
  const third = page.getByRole("button", { name: /^Twelve crates/ });
  press("j");
  expect(document.activeElement).toBe(first);
  press("j");
  press("j");
  expect(document.activeElement).toBe(third);
  press("j");
  press("k");
  expect(document.activeElement).toBe(second);
  // Enter is the key of a native button: it opens the row, which a click does here.
  expect(third.tagName).toBe("BUTTON");
  fireEvent.click(third);
  page.getByRole("link", { name: "Open chat" }).focus();
  press("Escape");
  expect(third.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(third);

  for (const held of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) press("e", held);
  press("E", { shiftKey: true });
  press("j", { metaKey: true });
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  press("j");
  expect(document.activeElement).toBe(field);
  field.remove();
  third.focus();
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  press("e");
  press("j");
  expect(document.activeElement).toBe(third);
  dialog.remove();
  expect(changes()).toEqual([]);

  // E from a link inside the open row.
  fireEvent.click(third);
  page.getByRole("link", { name: "Open chat" }).focus();
  press("e");
  await gone(page, /Twelve crates/);
  expect(changes()).toEqual([handledBody(main, true)]);
  // It was the last row of its section: the focus rule of a row that leaves applies, and nothing opens.
  await waitFor(() => expect(document.activeElement).toBe(page.getByRole("button", { name: /^Question 2\?/ })));
  expect(page.queryByRole("link", { name: "Open chat" })).toBeNull();

  // A text field that has text keeps its own undo.
  const typed = document.body.appendChild(document.createElement("input"));
  typed.value = "draft";
  typed.focus();
  press("z", { ctrlKey: true });
  typed.remove();
  expect(changes()).toHaveLength(1);
  press("z", { ctrlKey: true });
  const back = await page.findByRole("button", { name: /^Orla/ });
  expect(back.getAttribute("aria-expanded")).toBe("true");
  expect(changes().at(-1)).toEqual(handledBody(main, false));
});

it("gives the focus to the first remaining row after the last one of the section", async () => {
  atMonday();
  items = [ask(1), ask(2), main];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 2\?/ }));
  page.getAllByRole("button", { name: /^Orla/ })[0]!.focus();
  press("e");
  await gone(page, /Question 2\?/);
  focusedClosed(row(page, /^Question 1\?/));
  expect(within(root).queryByRole("textbox")).toBeNull();
});

it("keeps the item of a failed close and says what went wrong, also for a failed Undo", async () => {
  items = [thread, main];
  let fail = true;
  closing([{ id: "th_9", closed: false, generation: 1 }], (url) => url.endsWith("/close") && fail
    ? Response.json({ error: "Stop the thread's runs before closing it" }, { status: 409 })
    : url.endsWith("/reopen") ? Response.json({ error: "Thread not found" }, { status: 404 }) : undefined);
  const page = start();
  const circle = await page.findByRole("button", { name: "Close thread: Seeds ordered." });
  fireEvent.click(circle);
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t close thread. Stop the thread's runs before closing it");
  expect(page.getByRole("button", { name: /^Seeds ordered/ })).toBeTruthy();
  expect(page.queryByRole("button", { name: "Undo" })).toBeNull();
  const kept = circle.closest("li")!;
  expect(kept.querySelector(".done")).toBeNull();
  expect(kept.textContent).not.toContain("Closed");
  fail = false;
  fireEvent.click(circle);
  fireEvent.click(await page.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(page.getByRole("alert").textContent).toBe("Couldn’t undo. Thread not found"));
  expect(page.queryByRole("button", { name: /^Seeds ordered/ })).toBeNull();
});

it("does not bring a closed item back with a list read that started before the close", async () => {
  items = [main, roomReply];
  let held: ((response: Response) => void) | undefined;
  let hold = false;
  closing([], (url) => url === "/api/me/open-loops" && hold ? new Promise<Response>((resolve) => { held = resolve; }) : undefined);
  const page = start();
  const circle = await page.findByRole("button", { name: "Mark handled: Twelve crates." });
  hold = true;
  listRead();
  await waitFor(() => expect(held).toBeTruthy());
  hold = false;
  fireEvent.click(circle);
  await gone(page, /Twelve crates/);
  items = [roomReply];
  held!(Response.json({ items: [main, roomReply], questionCheck: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(page.queryByRole("button", { name: /Twelve crates/ })).toBeNull();
  // A newer reply is a new item of the same conversation.
  items = [{ ...main, at: now, text: "Thirteen crates." }, roomReply];
  listRead();
  await page.findByRole("button", { name: /^Thirteen crates/ });
});

it("keeps the message for six seconds, and longer while it has the focus or the pointer", async () => {
  items = [main, roomReply];
  closing();
  const page = start();
  const circle = await page.findByRole("button", { name: "Mark handled: Twelve crates." });
  vi.useFakeTimers();
  fireEvent.click(circle);
  await vi.advanceTimersByTimeAsync(500);
  const undo = page.getByRole("button", { name: "Undo" });
  undo.focus();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(undo.isConnected).toBe(true);
  undo.blur();
  fireEvent.pointerEnter(undo.parentElement!);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(undo.isConnected).toBe(true);
  fireEvent.pointerLeave(undo.parentElement!);
  await vi.advanceTimersByTimeAsync(5_900);
  expect(undo.isConnected).toBe(true);
  await vi.advanceTimersByTimeAsync(200);
  expect(undo.isConnected).toBe(false);
});

const box = (name = "Orla") => within(root).getByRole("textbox", { name: "Message to " + name }) as HTMLTextAreaElement;
const type = (field: HTMLTextAreaElement, text: string) => fireEvent.input(field, { target: { value: text } });
const posts = () => requests.filter(({ method, url }) => method === "POST" && url.endsWith("/messages"));
const anyId = expect.stringMatching(/.+/);

it("answers a Main question in its row: the item leaves, and the next row gets the focus and stays closed", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  exchanges = { q_1: exchange("Question 1?", ask(1).at), q_2: exchange("Question 2?", ask(2).at) };
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  const field = box();
  expect(document.activeElement).toBe(field);
  expect(field.placeholder).toBe("Reply to Orla");
  expect(field.closest("form")!.textContent).toContain("To Orla");
  const send = page.getByRole("button", { name: "Send" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  press("Enter");
  type(field, "Green, please.");
  expect(send.disabled).toBe(false);
  press("Enter", { shiftKey: true });
  expect(posts()).toEqual([]);
  press("Enter");
  await gone(page, /Question 1\?/);
  expect(changes()).toEqual([
    { method: "POST", url: "/api/agents/orla/messages",
      body: { sessionId: "durable-main", message: "Green, please.", clientSendId: anyId } },
    handledBody(ask(1), true),
  ]);
  expect(document.activeElement).toBe(row(page, /^Question 2\?/));
  expect(row(page, /^Question 2\?/).getAttribute("aria-expanded")).toBe("false");
  expect(within(root).queryByRole("textbox")).toBeNull();
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(page.queryByRole("button", { name: "Undo" })).toBeNull();
  // The user did not open the next loop: nothing reads it or marks it.
  expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.includes("exchange?id=")))
    .toEqual(["/api/me/open-loops/exchange?id=q_1"]);
  expect(agentMarks()).toEqual([{ agentId: "orla", thread: null, seenAt: ask(1).at }]);
});
/** Opens one row, types a reply and sends it with Enter. */
async function answer(page: ReturnType<typeof start>, row: RegExp, text: string, name?: string) {
  fireEvent.click(await page.findByRole("button", { name: row }));
  type(box(name), text);
  press("Enter");
}
const sent = () => posts().map(({ url, body }) => ({ url, ...(body as object) }));

const threadSend = { url: "/api/agents/orla/messages", sessionId: "thread:th_9", message: "Yes.", clientSendId: anyId };
it.each([
  ["a private thread", inThread(1), "Yes.", [threadSend]],
  ["a room, with the mention of the agent in front", { ...ask(1), place: { kind: "room", room: { id: "orchard", name: "Orchard" } } },
    "Yes.", [{ url: "/api/rooms/orchard/messages", message: "@orla Yes.", clientSendId: anyId }]],
  ["a room thread", inRoomThread(1), "Yes.",
    [{ url: "/api/rooms/orchard/threads/th_1/messages", message: "@orla Yes.", clientSendId: anyId }]],
  ["a room, with a text that mentions the agent already", inRoomThread(1), "Yes, @orla.",
    [{ url: "/api/rooms/orchard/threads/th_1/messages", message: "Yes, @orla.", clientSendId: anyId }]],
  ["a room, with a mention of another agent", inRoomThread(1), "@bram knows.",
    [{ url: "/api/rooms/orchard/threads/th_1/messages", message: "@orla @bram knows.", clientSendId: anyId }]],
  ["a room, for a borrowed agent", { ...inRoomThread(1), agent: { id: "orla@studio.local", name: "Orla" } }, "Yes.",
    [{ url: "/api/rooms/orchard/threads/th_1/messages", message: "@orla Yes.", clientSendId: anyId }]],
])("sends a reply to %s", async (_name, item, text, expected) => {
  atMonday();
  items = [item];
  closing();
  const page = start();
  await answer(page, /^Question 1\?/, text);
  await gone(page, /Question 1\?/);
  expect(sent()).toEqual(expected);
  expect(changes().at(-1)).toEqual(handledBody(item, true));
});

it("names the agent and the room before a reply", async () => {
  items = [roomReply];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Use the large crates/ }));
  expect(box("Bram").closest("form")!.textContent).toContain("To Bram in #Orchard");
});

it("reopens a closed private thread and sends the reply once more with the same send ID", async () => {
  atMonday();
  items = [inThread(1)];
  let closed = true;
  closing([], (url) => {
    if (url.endsWith("/reopen")) closed = false;
    return url.endsWith("/messages") && closed ? Response.json({ error: "Thread is closed" }, { status: 409 }) : undefined;
  });
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  await gone(page, /Question 1\?/);
  expect(changes().map(({ method, url }) => `${method} ${url}`)).toEqual([
    "POST /api/agents/orla/messages", "POST /api/agents/orla/threads/th_9/reopen", "POST /api/agents/orla/messages",
    "PUT /api/me/open-loops/handled",
  ]);
  expect(sent()[0]).toEqual(sent()[1]);
});
/** A send that waits until the test lets it through, or refuses it. */
function heldSend() {
  let release!: (response?: Response) => void;
  const held = new Promise<Response>((resolve) => {
    release = (response = Response.json({ status: "accepted" })) => resolve(response);
  });
  return { release, route: (url: string) => url.endsWith("/messages") ? held : undefined };
}
const refused = () => Response.json({ error: "The agent is offline." }, { status: 503 });
const sendId = (n: number) => (posts()[n]!.body as { clientSendId: string }).clientSendId;

it("keeps the item and the text of a failed send, and sends it again with the same send ID", async () => {
  items = [main, roomReply];
  let fail = true;
  closing([], (url) => url.endsWith("/messages") && fail ? refused() : undefined);
  const page = start();
  await answer(page, /^Twelve crates/, "Keep them dry.");
  const alert = await page.findByRole("alert");
  expect(alert.textContent).toBe("Couldn’t send to Orla. The agent is offline.");
  expect(box().value).toBe("Keep them dry.");
  expect(box().readOnly).toBe(false);
  expect(changes()).toHaveLength(1);
  press("Enter");
  await page.findByRole("alert");
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(sendId(1)).toBe(sendId(0));
  await waitFor(() => expect(box().readOnly).toBe(false));
  type(box(), "Keep them very dry.");
  fail = false;
  press("Enter");
  await gone(page, /Twelve crates/);
  expect(sendId(2)).not.toBe(sendId(0));
  expect(page.queryByRole("alert")).toBeNull();
});

it("shows no error when only the handled mark fails", async () => {
  items = [main, roomReply];
  closing([], (url) => url.endsWith("/handled") ? refused() : undefined);
  const page = start();
  await answer(page, /^Twelve crates/, "Good.");
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(page.queryByRole("alert")).toBeNull();
});

it("locks the item while its send runs, and keeps another open row when the send is accepted", async () => {
  atMonday();
  items = [ask(1), ask(2), ask(3)];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  expect(box().readOnly).toBe(true);
  expect((page.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  press("Enter");
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Question 1?" }));
  fireEvent.click(page.getByRole("button", { name: /^Question 3\?/ }));
  const other = box();
  type(other, "Later.");
  release();
  await gone(page, /Question 1\?/);
  expect(posts()).toHaveLength(1);
  expect(changes().slice(1)).toEqual([handledBody(ask(1), true)]);
  expect(document.activeElement).toBe(other);
  expect(other.value).toBe("Later.");
});

it("says in the message that a send failed when its row is not open, and keeps text and reason", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  fireEvent.click(page.getByRole("button", { name: /^Question 2\?/ }));
  release(refused());
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t send to Orla. The agent is offline.");
  expect(document.activeElement).toBe(box());
  fireEvent.click(page.getByRole("button", { name: /^Question 1\?/ }));
  expect(box().value).toBe("Yes.");
  expect(page.getAllByRole("alert").map((alert) => alert.textContent))
    .toContain("Couldn’t send to Orla. The agent is offline.");
});

it("marks a sent item as handled also after the user left the page", async () => {
  items = [main];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Twelve crates/, "Good.");
  fireEvent.click(within(page.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "Chats" }));
  release();
  await waitFor(() => expect(changes().at(-1)).toEqual(handledBody(main, true)));
});

it.each([["Main", main, /^Twelve crates/, "Orla", "/stop"], ["a room", roomReply, /^Use the large crates/, "Bram", " /abort "]])(
  "sends no stop command to %s", async (_name, item, row, name, command) => {
    items = [item];
    closing();
    const page = start();
    await answer(page, row, command, name);
    // At once, and never "Sent".
    expect(page.queryByText("Sent")).toBeNull();
    expect((await page.findByRole("alert")).textContent).toContain("Use this command in the chat.");
    expect(box(name).value).toBe(command);
    expect(changes()).toEqual([]);
  });
const row = (page: ReturnType<typeof start>, name: RegExp) => page.getByRole("button", { name });
const nextRead = async () => {
  listRead();
  await new Promise((resolve) => setTimeout(resolve, 300));
};

it("keeps the unsent text of each item through other rows", async () => {
  items = [main, ladder];
  closing();
  const page = start();
  await page.findByRole("region", { name: "New replies 2" });
  fireEvent.click(row(page, /^Ladder repair/));
  type(box(), "Order the wood.");
  fireEvent.click(row(page, /^Twelve crates/));
  expect(box().value).toBe("");
  fireEvent.click(row(page, /^Ladder repair/));
  expect(box().value).toBe("Order the wood.");
});

it("keeps a read reply with unsent text in its section, and lets it go when the box is empty", async () => {
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  items = [main, roomReply];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await waitFor(() => expect(agentMarks()).toHaveLength(1));
  type(box(), "Keep them.");
  items = [roomReply];
  await nextRead();
  fireEvent.click(row(page, /^Orla/));
  expect(page.getByRole("region", { name: "New replies 2" })).toBeTruthy();
  fireEvent.click(row(page, /^Twelve crates/));
  type(box(), "");
  fireEvent.click(row(page, /^Orla/));
  expect(page.queryByRole("button", { name: /Twelve crates/ })).toBeNull();
  expect(page.getByRole("region", { name: "New replies 1" })).toBeTruthy();
});

it("keeps the text, the focus and the caret while the row moves to another section", async () => {
  items = [main];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  const before = box();
  type(before, "Order the wood.");
  before.setSelectionRange(3, 8);
  await nextRead();
  expect(box()).toBe(before);
  items = [{ ...main, type: "question", status: "waiting", text: "Which shelf?", at: now }];
  await nextRead();
  expect(page.getByRole("region", { name: "Waiting for you 1" })).toBeTruthy();
  expect(box().value).toBe("Order the wood.");
  expect(document.activeElement).toBe(box());
  expect([box().selectionStart, box().selectionEnd]).toEqual([3, 8]);
});

it("sends to the agent that the row had when the text started, when another agent replies in the room", async () => {
  items = [roomReply];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Use the large crates/ }));
  type(box("Bram"), "Fine.");
  items = [{ ...roomReply, agent: orla, text: "I disagree.", at: now }];
  await nextRead();
  expect(row(page, /^Orla/)).toBeTruthy();
  expect(box("Bram").placeholder).toBe("Reply to Bram");
  press("Enter");
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Bram"));
  expect(sent()).toEqual([{ url: "/api/rooms/orchard/threads/th_1/messages", message: "@bram Fine.", clientSendId: anyId }]);
  // `handled` takes the reply that the row showed at the send.
  expect(changes().at(-1)).toEqual(handledBody({ ...roomReply, at: now }, true));
});

it("gives an empty box to the agent that the row has now", async () => {
  items = [roomReply];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Use the large crates/ }));
  type(box("Bram"), "Fine.");
  type(box("Bram"), "");
  items = [{ ...roomReply, agent: orla, text: "I disagree.", at: now }];
  await nextRead();
  expect(box("Orla").placeholder).toBe("Reply to Orla");
});

it("drops the unsent text of an item that the user closes", async () => {
  items = [main, roomReply];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  type(box(), "Keep them.");
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Twelve crates." }));
  await gone(page, /Twelve crates/);
  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(box().value).toBe(""));
});
it("collapses with Escape and gives the row the focus, and leaves the keys of a text composition alone", async () => {
  items = [main];
  closing();
  const page = start();
  const collapsed = await page.findByRole("button", { name: /^Twelve crates/ });
  fireEvent.click(collapsed);
  type(box(), "Keep");
  press("Enter", { isComposing: true });
  press("Escape", { isComposing: true });
  // Safari ends a composition before the key: only the key code says so.
  press("Enter", { keyCode: 229 });
  expect(collapsed.getAttribute("aria-expanded")).toBe("true");
  press("j");
  press("e");
  expect(document.activeElement).toBe(box());
  expect(changes()).toEqual([]);
  press("Escape");
  expect(collapsed.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(collapsed);
});

it("gives the focus to Back and not to the box at phone width, also when a reply shows the list again", async () => {
  atPhone();
  atMonday();
  items = [ask(1), ask(2)];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  expect(document.activeElement).toBe(back());
  type(box(), "Yes.");
  box().focus();
  press("Enter");
  await gone(page, /Question 1\?/);
  expect(fullItem()).toBeNull();
  focusedClosed(row(page, /^Question 2\?/));
  expect(posts()).toHaveLength(1);
});

it("shows a disabled box in an impersonated session, and leaves the focus on the row", async () => {
  impersonating = true;
  multiUser = true;
  items = [main];
  routes();
  const page = start();
  const collapsed = await page.findByRole("button", { name: /^Twelve crates/ });
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/impersonation/status")).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  collapsed.focus();
  fireEvent.click(collapsed);
  expect(box().disabled).toBe(true);
  expect(box().placeholder).toBe("Read-only — exit impersonation to send.");
  expect(document.activeElement).toBe(collapsed);
});
it("answers the last row of its section, and opens nothing", async () => {
  items = [ask(1), main];
  closing();
  const page = start();
  await answer(page, /^Twelve crates/, "Any news?");
  await waitFor(() => expect(page.queryByRole("region", { name: /New replies/ })).toBeNull());
  await waitFor(() => expect(changes().map(({ url }) => url)).toEqual(["/api/agents/orla/messages", "/api/me/open-loops/handled"]));
  expect(document.activeElement).toBe(row(page, /^Question 1/));
  expect(row(page, /^Question 1/).getAttribute("aria-expanded")).toBe("false");
});
it("does not close a thread while the reply to one of its items goes out", async () => {
  atMonday();
  items = [inThread(1), inThread(2)];
  const { release, route } = heldSend();
  closing([{ id: "th_9", closed: false, generation: 1 }], route);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  fireEvent.click(page.getByRole("button", { name: "Close thread: Question 2?" }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(changes().filter(({ url }) => url.endsWith("/close"))).toEqual([]);
  release();
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
});

it("uses the first send ID again for a text that failed before another one", async () => {
  items = [main];
  closing([], (url) => url.endsWith("/messages") ? refused() : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  for (const [n, text] of ["Yes.", "No.", "Yes."].entries()) {
    type(box(), text);
    press("Enter");
    await waitFor(() => expect(posts()).toHaveLength(n + 1));
    await page.findByRole("alert");
  }
  expect(sendId(2)).toBe(sendId(0));
  expect(sendId(1)).not.toBe(sendId(0));
});

it("keeps the full-screen item while its row moves to another section, and then gives that row the focus", async () => {
  atPhone();
  items = [main];
  exchanges["i-main"] = exchange("The ladder is fixed.", now);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  items = [{ ...main, type: "question", status: "waiting", text: "The ladder is fixed.", at: now }];
  await nextRead();
  expect(page.getByRole("dialog", { name: "The ladder is fixed." })).toBeTruthy();
  expect(document.activeElement).toBe(back());
  fireEvent.click(back());
  expect(document.activeElement).toBe(row(page, /^Orla|^The ladder/));
});

it("sends no reply to an item of a thread while the close of that thread runs", async () => {
  atMonday();
  items = [inThread(1), inThread(2)];
  let release!: () => void;
  const held = new Promise<Response>((resolve) => { release = () => resolve(Response.json({})); });
  closing([{ id: "th_9", closed: false, generation: 1 }], (url) => url.endsWith("/close") ? held : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  fireEvent.click(page.getByRole("button", { name: "Close thread: Question 2?" }));
  type(box(), "Yes.");
  press("Enter");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(posts()).toEqual([]);
  release();
  await waitFor(() => expect(status(page).textContent).toBe("Thread closed"));
});

it("gives the same text a new send ID when it goes to another agent", async () => {
  items = [roomReply];
  closing([], (url) => url.endsWith("/messages") ? refused() : undefined);
  const page = start();
  await answer(page, /^Use the large crates/, "Fine.", "Bram");
  await page.findByRole("alert");
  type(box("Bram"), "");
  items = [{ ...roomReply, agent: orla, text: "I disagree.", at: now }];
  await nextRead();
  type(box("Orla"), "Fine.");
  press("Enter");
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(sendId(1)).not.toBe(sendId(0));
});

const localAgents = [
  { id: "orla", name: "Orla", durable: true },
  { id: "bram", name: "Bram", durable: true },
  { id: "classic", name: "Classic" },
  { id: "far@lab", name: "Far", durable: true, gateway: "lab" },
];
const threadPosts = () => requests.filter(({ method, url }) => method === "POST" && url.endsWith("/threads"));
const threadBody = (n = 0) => threadPosts()[n]!.body as { message: string; clientSendId: string };

/** A gateway with agents. `threadAnswer` answers the start of a thread. */
function dispatching(threadAnswer: () => Response | Promise<Response> | undefined = () => undefined, mainAgent = "bram") {
  closing([], (url) => {
    if (url === "/api/agents") return Response.json(localAgents);
    if (url === "/api/me/main-agent") return Response.json({ mainAgentId: mainAgent, accessible: true, pickerDismissedAt: null });
    if (url.endsWith("/threads") && requests.at(-1)?.url === url && requests.at(-1)?.body) {
      return threadAnswer() ?? Response.json({ id: "th_new" }, { status: 201 });
    }
  });
}

const picker = (name = "Orla") => within(root).getByRole("button", { name: `Send to ${name}. Change agent` });
const pickAgent = (from: string, to: string) => {
  fireEvent.click(picker(from));
  fireEvent.click(within(root).getByRole("menuitemradio", { name: to }));
};
const newTaskButton = () => within(root).getByRole("button", { name: "New task" }) as HTMLButtonElement;
const taskBox = () => within(root).queryByRole("textbox", { name: "New task" }) as HTMLTextAreaElement | null;
const origin = () => window.location.origin;

it("redirects a question to another agent in a new thread that quotes it, and opens no other item", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  exchanges = { q_1: { request: { author: "Sam", self: true, text: "Count them.\nAll of them.", at: now },
    reply: { text: "There are many.", at: now } } };
  dispatching();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  await page.findByText("There are many.");
  type(box(), "Please take this.");
  await waitFor(() => expect(picker().hasAttribute("disabled")).toBe(false));
  fireEvent.click(picker());
  await waitFor(() => expect(page.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Orla", "Bram"]));
  expect(page.getByRole("menuitemradio", { name: "Orla" }).getAttribute("aria-checked")).toBe("true");
  // Escape closes the picker only.
  press("Escape");
  expect(page.queryByRole("menu")).toBeNull();
  expect(box().value).toBe("Please take this.");

  pickAgent("Orla", "Bram");
  const field = box("Bram");
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("Please take this.");
  expect(field.placeholder).toBe("Tell Bram what to do");
  const notice = page.getByText("Starts a new thread with Bram and quotes this message.");
  expect(notice.getAttribute("aria-live")).toBe("polite");
  // The own agent of the item brings the normal reply back.
  pickAgent("Bram", "Orla");
  expect(box().placeholder).toBe("Reply to Orla");
  expect(page.queryByText(/Starts a new thread/)).toBeNull();
  pickAgent("Orla", "Bram");

  press("Enter");
  await gone(page, /Question 1\?/);
  expect(changes()).toEqual([
    { method: "POST", url: "/api/agents/bram/threads", body: { clientSendId: anyId, message: [
      "Please take this.", "",
      "> **You:** Count them.", "> All of them.", ">", "> **Orla:** There are many.", ">", "> **Question:** Question 1?", "",
      `From Orla in Main: ${origin()}/chat/orla`,
    ].join("\n") } },
    handledBody(ask(1), true),
  ]);
  expect(within(root).queryByRole("textbox")).toBeNull();
  expect(document.activeElement?.matches(".open-loops-row")).toBe(true);
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Bram"));
  expect(page.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("redirects two replies of threads, with the name of the person and the place of each", async () => {
  items = [roomReply, ladder];
  exchanges = { "i-room": { request: { author: "Robin", self: false, text: "Which crates?", at: now },
    reply: { text: "Use the large crates.", at: now } }, "i-quiet": { reply: { text: "The ladder waits.", at: now } } };
  dispatching();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Use the large crates/ }));
  await page.findByText("Which crates?");
  expect(picker("Bram in #Orchard").textContent).toBe("To Bram in #Orchard");
  pickAgent("Bram in #Orchard", "Orla");
  type(box(), "Check this.");
  press("Enter");
  await gone(page, /large crates/);
  // The user opens the next reply, which has the focus.
  fireEvent.click(document.activeElement!);
  await page.findByText("The ladder waits.");
  pickAgent("Orla", "Bram");
  type(box("Bram"), "Finish it.");
  press("Enter");
  await gone(page, /Ladder repair/);
  expect(changes().map(({ url, body }) => [url, (body as { message?: string }).message ?? body])).toEqual([
    ["/api/agents/orla/threads", "Check this.\n\n> **Robin:** Which crates?\n>\n> **Bram:** Use the large crates.\n\n" +
      `From Bram in Crate sizes: ${origin()}/rooms/orchard?thread=th_1`],
    ["/api/me/open-loops/handled", { id: "i-room", at: roomReply.at, handled: true }],
    ["/api/agents/bram/threads", "Finish it.\n\n> **Orla:** The ladder waits.\n\n" +
      `From Orla in Ladder repair: ${origin()}/chat/orla?thread=th_2`],
    ["/api/me/open-loops/handled", { id: "i-quiet", at: ladder.at, handled: true }],
  ]);
});

it("keeps the text of a failed redirect, reads a missing exchange first, and retries with the same send ID", async () => {
  items = [main];
  let failRead = true;
  let failStart = true;
  dispatching(() => failStart ? refused() : undefined);
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => String(input).includes("/exchange?")
    ? Promise.resolve(failRead ? refused() : Response.json({ reply: { text: "Twelve crates.", at: now } }))
    : answer(input, init));
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await waitFor(() => expect(picker().hasAttribute("disabled")).toBe(false));
  await waitFor(() => { fireEvent.click(picker()); within(root).getByRole("menuitemradio", { name: "Bram" }); });
  fireEvent.click(page.getByRole("menuitemradio", { name: "Bram" }));
  type(box("Bram"), "Keep them dry.");
  press("Enter");
  expect((await page.findByText(/Couldn’t send to/)).closest("[role=alert]")).toBeTruthy();
  expect(threadPosts()).toEqual([]);
  failRead = false;
  press("Enter");
  await waitFor(() => expect(threadPosts()).toHaveLength(1));
  await page.findByText("The agent is offline.");
  expect(box("Bram").value).toBe("Keep them dry.");
  failStart = false;
  press("Enter");
  await gone(page, /Twelve crates/);
  expect(threadPosts()).toHaveLength(2);
  expect(threadBody(1).clientSendId).toBe(threadBody(0).clientSendId);
  expect(threadBody(1).message).toContain("> **Orla:** Twelve crates.");
});

it("starts a task from the button or N with the main agent, and keeps the text over Cancel and Escape", async () => {
  items = [main];
  dispatching();
  const page = start();
  await page.findByRole("button", { name: /^Twelve crates/ });
  press("n");
  const field = taskBox()!;
  expect(document.activeElement).toBe(field);
  expect(field.placeholder).toBe("What needs doing?");
  await waitFor(() => expect(picker("Bram")).toBeTruthy());
  type(field, "Order the seeds.");
  fireEvent.click(page.getByRole("button", { name: "Cancel" }));
  expect(taskBox()).toBeNull();
  expect(document.activeElement).toBe(newTaskButton());
  fireEvent.click(newTaskButton());
  expect(taskBox()!.value).toBe("Order the seeds.");
  expect(document.activeElement).toBe(taskBox());
  press("Escape");
  expect(taskBox()).toBeNull();
  expect(document.activeElement).toBe(newTaskButton());
  press("n");
  pickAgent("Bram", "Orla");
  expect(document.activeElement).toBe(taskBox());
  press("Enter");
  await waitFor(() => expect(taskBox()).toBeNull());
  expect(changes()).toEqual([
    { method: "POST", url: "/api/agents/orla/threads", body: { message: "Order the seeds.", clientSendId: anyId } },
  ]);
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(document.activeElement).toBe(newTaskButton());
  press("n");
  expect(taskBox()!.value).toBe("");
});

it("says that a task failed when its box is closed, and keeps the text and the reason", async () => {
  items = [];
  let release!: () => void;
  const held = new Promise<Response>((resolve) => { release = () => resolve(refused()); });
  dispatching(() => held);
  const page = start();
  await page.findByText("No agent is waiting for you.");
  fireEvent.click(newTaskButton());
  await waitFor(() => expect(picker("Bram")).toBeTruthy());
  type(taskBox()!, "/stop");
  press("Enter");
  await page.findByText("Use this command in the chat.");
  expect(threadPosts()).toEqual([]);
  type(taskBox()!, "Order the seeds.");
  press("Enter");
  press("Escape");
  release();
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t send to Bram");
  fireEvent.click(newTaskButton());
  expect(taskBox()!.value).toBe("Order the seeds.");
  expect(page.getByText("The agent is offline.")).toBeTruthy();
});

it("says that the agents did not load, and reads them again when the box opens again", async () => {
  items = [];
  let fail = true;
  closing([], (url) => url === "/api/agents" ? (fail ? refused() : Response.json(localAgents)) : undefined);
  const page = start();
  await page.findByText("No agent is waiting for you.");
  fireEvent.click(newTaskButton());
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t load your agents.");
  fail = false;
  fireEvent.click(newTaskButton());
  fireEvent.click(newTaskButton());
  await waitFor(() => expect(picker("Orla")).toBeTruthy());
});

it("turns New task, the picker off in an impersonated session", async () => {
  items = [ladder];
  multiUser = true;
  impersonating = true;
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Ladder repair/ }));
  await waitFor(() => expect(newTaskButton().disabled).toBe(true));
  expect((picker() as HTMLButtonElement).disabled).toBe(true);
  press("n");
  expect(taskBox()).toBeNull();
});

it("quotes the newest message of a thread that changed while its row is open", async () => {
  items = [ladder];
  exchanges = { "i-quiet": { reply: { text: "The ladder waits.", at: ladder.at } } };
  dispatching();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Ladder repair/ }));
  await page.findByText("The ladder waits.");
  exchanges = { "i-quiet": { reply: { text: "The ladder is done.", at: ladder.at + min } } };
  items = [{ ...ladder, at: ladder.at + min }];
  listRead();
  await page.findByText("The ladder is done.");
  pickAgent("Orla", "Bram");
  type(box("Bram"), "Check it.");
  press("Enter");
  await gone(page, /Ladder repair/);
  expect(threadBody().message).toContain("> **Orla:** The ladder is done.");
  expect(changes().at(-1)).toEqual(handledBody({ id: ladder.id, at: ladder.at + min }, true));
});

it("reads the exchange again for a redirect when the read of a newer one failed", async () => {
  items = [ladder];
  exchanges = { "i-quiet": { reply: { text: "The ladder waits.", at: ladder.at } } };
  dispatching();
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let failRead = false;
  vi.mocked(fetch).mockImplementation((input, init) => failRead && String(input).includes("/exchange?")
    ? Promise.resolve(refused()) : answer(input, init));
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Ladder repair/ }));
  await page.findByText("The ladder waits.");
  failRead = true;
  items = [{ ...ladder, text: "Ladder repair, part two", at: ladder.at + min }];
  listRead();
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/exchange?"))).toHaveLength(2));
  pickAgent("Orla", "Bram");
  type(box("Bram"), "Check it.");
  press("Enter");
  expect((await page.findByRole("alert")).textContent).toMatch(/^Couldn’t send to Bram\./);
  expect(threadPosts()).toEqual([]);
});

it("reads a repeated question again for a redirect when its last read failed", async () => {
  atMonday();
  items = [ask(1)];
  exchanges = { q_1: { reply: { text: "First version.", at: now } } };
  dispatching();
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let failRead = false;
  let failedReads = 0;
  vi.mocked(fetch).mockImplementation((input, init) => failRead && String(input).includes("/exchange?")
    ? (failedReads++, Promise.resolve(refused())) : answer(input, init));
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  await page.findByText("First version.");
  failRead = true;
  listRead();
  await waitFor(() => expect(failedReads).toBe(1));
  pickAgent("Orla", "Bram");
  type(box("Bram"), "Check it.");
  press("Enter");
  expect((await page.findByRole("alert")).textContent).toMatch(/^Couldn’t send to Bram\./);
  expect(threadPosts()).toEqual([]);
});

// Last: the saved setting stays off for the rest of the file.
const gateUrl = "https://tracker.example.test/issues/ORC-7";
const posted = { id: "q_p", type: "question", status: "waiting", key: "ORC-7", agent: orla, place: { kind: "none" },
  text: "Which gate do we open?", at: now - 2 * day - min, href: "/chat/orla", source: { url: gateUrl, title: "ORC-7 Gate plan" } };
const link = (page: ReturnType<typeof start>, name: string | RegExp) => page.queryByRole("link", { name }) as HTMLAnchorElement | null;

it("shows a posted item with its source in the row and a link to it in the open row", async () => {
  items = [posted,
    { ...posted, id: "q_host", text: "Which bed?", source: { url: gateUrl } },
    { ...posted, id: "q_bare", text: "Which day?", source: undefined },
    { ...posted, id: "q_chat", text: "Which hose?", place: { kind: "main" } }];
  closing();
  const page = start();
  const row = await page.findByRole("button", { name: /^Which gate/ });
  expect(row.textContent).toBe("Which gate do we open?OrlaORC-7 Gate plan2 dUnread");
  expect(page.getByRole("button", { name: /^Which bed/ }).textContent).toBe("Which bed?Orlatracker.example.test2 dUnread");
  expect(page.getByRole("button", { name: /^Which day/ }).textContent).toBe("Which day?Orla2 dUnread");
  expect(page.getByRole("button", { name: /^Which hose/ }).textContent).toBe("Which hose?Orla2 dUnread");

  fireEvent.click(row);
  const source = link(page, "Open ORC-7 Gate plan")!;
  expect(source.getAttribute("href")).toBe(gateUrl);
  expect(source.target).toBe("_blank");
  expect(source.rel).toContain("noopener");
  expect(link(page, "Open chat")).toBeNull();
  expect(row.textContent).toBe("OrlaORC-7 Gate plan2 d");

  fireEvent.click(page.getByRole("button", { name: /^Which bed/ }));
  expect(link(page, "Open source")!.getAttribute("href")).toBe(gateUrl);
  fireEvent.click(page.getByRole("button", { name: /^Which day/ }));
  expect(page.queryAllByRole("link", { name: /^Open (source|chat|ORC)/ })).toEqual([]);
  fireEvent.click(page.getByRole("button", { name: /^Which hose/ }));
  expect(link(page, "Open chat")!.getAttribute("href")).toBe("/chat/orla");
  expect(link(page, "Open ORC-7 Gate plan")).toBeTruthy();
});

const gateContext = { q_p: { reply: { text: "The beds are ready.\n\n**Suggested answer:** North.", at: now } } };
const gateQuote = "> **Orla:** The beds are ready.\n>\n> **Suggested answer:** North.\n>\n> **Question:** Which gate do we open?";
const gateTail = `Source: ${gateUrl}\nKey: ORC-7`;
const handledWith = (item: { id: string; at: number }, thread?: string) => ({ method: "PUT", url: "/api/me/open-loops/handled",
  body: { id: item.id, at: item.at, handled: true, ...(thread && { thread }) } });

it("answers a posted item without a chat in a new thread that quotes it, and saves that thread", async () => {
  items = [posted];
  exchanges = gateContext;
  let fail = true;
  dispatching(() => fail ? refused() : undefined);
  const page = start();
  await answer(page, /^Which gate/, "North, please.");
  await page.findByText("The agent is offline.");
  expect(box().value).toBe("North, please.");
  expect(changes()).toHaveLength(1);
  fail = false;
  press("Enter");
  await gone(page, /Which gate/);
  const message = `North, please.\n\n${gateQuote}\n\n${gateTail}`;
  const sent = threadBody(0).clientSendId;
  const first = { method: "POST", url: "/api/agents/orla/threads", body: { clientSendId: sent, message } };
  expect(changes()).toEqual([first, first, handledWith(posted, sent)]);
});

it("answers a posted item that has a thread in that thread, with the quote", async () => {
  items = [{ ...posted, place: { kind: "thread", thread: { id: "th_7", title: "North, please." } } }];
  exchanges = gateContext;
  closing();
  const page = start();
  await answer(page, /^Which gate/, "Still north.");
  await gone(page, /Which gate/);
  expect(changes()).toEqual([
    { method: "POST", url: "/api/agents/orla/messages", body: { sessionId: "thread:th_7", clientSendId: anyId,
      message: `Still north.\n\n${gateQuote}\n\n${gateTail}` } },
    handledWith(posted),
  ]);
});

it("answers a posted item in a room without a second agent from a name in its quote", async () => {
  items = [{ ...posted, key: "@bram-7", place: roomReply.place, href: roomReply.href,
    source: { url: "https://tracker.example.test/@bram/7" } }];
  exchanges = { q_p: { reply: { text: "Ask @bram or @orla about it.", at: now } } };
  closing();
  const page = start();
  await answer(page, /^Which gate/, "North, please.");
  await gone(page, /Which gate/);
  const { message } = changes()[0]!.body as { message: string };
  // The gateway reads each of these mentions, also in a quote.
  expect(roomMentions(message, ["orla", "bram"])).toEqual(["orla"]);
  expect(message.startsWith("@orla North, please.\n\n> **Orla:** Ask @\u2060bram or @\u2060orla about it.")).toBe(true);
  expect(message.endsWith("Source: https://tracker.example.test/%40bram/7\nKey: @\u2060bram-7")).toBe(true);
  expect(message).not.toContain("From Orla in");
  expect(changes()[1]).toEqual(handledWith(posted));
});

it("redirects a posted item with its source and no thread in the handled mark", async () => {
  items = [posted, { ...posted, id: "q_chat", text: "Which hose?", place: { kind: "main" } }];
  exchanges = { ...gateContext, q_chat: { reply: { text: "Two hoses.", at: now } } };
  dispatching();
  const page = start();
  for (const [row, text] of [[/^Which gate/, "Check the gate."], [/^Which hose/, "Check the hose."]] as const) {
    if (!page.queryByRole("textbox", { name: "Message to Orla" })) {
      fireEvent.click(await page.findByRole("button", { name: row }));
    }
    await waitFor(() => expect(picker().hasAttribute("disabled")).toBe(false));
    await waitFor(() => { fireEvent.click(picker()); within(root).getByRole("menuitemradio", { name: "Bram" }); });
    fireEvent.click(page.getByRole("menuitemradio", { name: "Bram" }));
    type(box("Bram"), text);
    press("Enter");
    await gone(page, new RegExp(row.source.slice(1)));
  }
  expect(changes().map(({ body }) => (body as { message?: string }).message ?? body)).toEqual([
    `Check the gate.\n\n${gateQuote}\n\n${gateTail}`,
    handledWith(posted).body,
    "Check the hose.\n\n> **Orla:** Two hoses.\n>\n> **Question:** Which hose?\n\n" +
      `From Orla in Main: ${origin()}/chat/orla\n\n${gateTail}`,
    { id: "q_chat", at: posted.at, handled: true },
  ]);
});

const postedLoop = { ...posted, id: "q_loop", type: "loop", status: "quiet", key: "ORC-9", text: "The fence waits for wood." };

it("reads an open posted question again, which can be posted again with the same age", async () => {
  items = [{ ...postedLoop, type: "question", status: "waiting" }];
  exchanges = { q_loop: { reply: { text: "No wood yet.", at: now } } };
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^The fence/ }));
  await page.findByText("No wood yet.");
  exchanges = { q_loop: { reply: { text: "The wood is here.", at: now } } };
  listRead();
  await page.findByText("The wood is here.");
});

it.each([
  ["question", { ...posted }],
])("closes a posted %s and puts it back with Undo", async (_type, item) => {
  items = [item];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Mark handled: " + item.text }));
  await gone(page, new RegExp(item.text.slice(0, 8)));
  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(changes()).toEqual([handledBody(item, true), handledBody(item, false)]));
});

it("takes a posted loop with the close of its thread, and Undo puts it back", async () => {
  const place = thread.place;
  items = [{ ...posted, place }, { ...postedLoop, place }];
  closing([{ id: "th_9", generation: 1, closed: false }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Close thread: Which gate do we open?" }));
  await waitFor(() => expect(page.queryByRole("region", { name: /Waiting for you/ })).toBeNull());
  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(changes().filter(({ url }) => url.endsWith("/handled"))).toHaveLength(2));
  expect(changes().filter(({ url }) => url.endsWith("/handled"))).toEqual(
    expect.arrayContaining([handledBody(posted, false), handledBody(postedLoop, false)]));
});

it.each([
  [[posted], "1 item waits for your answer, the oldest for 2 days."],
  [[main], "1 new reply."],
])("counts posted questions in the header without question detection", async (listed, line) => {
  items = listed;
  questionCheck = false;
  routes();
  const page = start();
  await page.findByText(line);
  expect(page.getByText(/^Question detection is off/)).toBeTruthy();
});

// Memory loops: an item from the memory of an agent has no chat and no thread.
const loop = (id: string, over: object = {}) => ({ id, type: "loop", status: "waiting", agent: orla,
  place: { kind: "memory", opens: "chat" }, text: "Which pallet do we use?", at: monday - 10 * day, href: "/chat/orla", ...over });
const undated = (id: string, over: object = {}) => ({ ...loop(id, over), at: undefined });

it("shows waiting memory loops as question rows, with a due date, an age or no date", async () => {
  atMonday();
  items = [
    undated("m_none", { text: "Who holds the shed key?" }),
    loop("m_old"),
    loop("m_due", { text: "Which day for the van?", due: "2027-01-05" }),
  ];
  exchanges = { m_none: { reply: { text: "The key is **lost**." } } };
  routes();
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 3" });
  expect(rows(section)).toEqual([
    "Which day for the van?Orla’s memoryDue tomorrow",
    "Which pallet do we use?Orla’s memory10 d",
    "Who holds the shed key?Orla’s memoryno date",
  ]);
  const row = page.getByRole("button", { name: /^Who holds/ });
  fireEvent.click(row);
  await page.findByText("lost");
  expect(row.textContent).toBe("Who holds the shed key?Orla’s memoryno date");
  const item = row.closest("li")!;
  expect(within(item).getAllByText("Who holds the shed key?")).toHaveLength(1);
  expect(box().closest("form")!.textContent).toContain("To Orla");
  expect(within(item).getByRole("button", { name: "Close loop" })).toBeTruthy();
});

it.each([
  [[loop("m_old"), undated("m_none")], "2 items wait for your answer, the oldest for 10 days."],
  [[undated("m_none")], "1 item waits for your answer."],
])("counts memory loops in the header and takes the wait from dated items only", async (listed, line) => {
  atMonday();
  items = listed;
  routes();
  const page = start();
  expect(await page.findByText(line)).toBeTruthy();
});

it.each([
  [30_000, "just now"], [60 * min, "1 hour ago"], [5 * 60 * min, "5 hours ago"], [day, "1 day ago"],
])("writes the age of a full-screen memory loop out in words", async (age, words) => {
  atMonday();
  atPhone();
  items = [loop("m", { at: monday - age })];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which pallet/ }));
  expect(page.getByText(`From memory, last updated ${words}`)).toBeTruthy();
});

it.each([
  ["chat", "/chat/orla", "Open chat"],
  ["room", "/rooms/orchard", "Open room"],
  ["runs", "/agents/orla/schedules/j1/runs", "Open runs"],
])("links a memory loop of a %s to its source", async (opens, href, name) => {
  items = [loop("m", { place: { kind: "memory", opens }, href })];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which pallet/ }));
  expect(page.getByRole("link", { name }).getAttribute("href")).toBe(href);
});

it.each([
  ["a date", loop("m")],
  ["no date", undated("m")],
])("closes a memory loop with %s from its circle and puts it back with Undo", async (_name, item) => {
  items = [item];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Close loop: Which pallet do we use?" }));
  await gone(page, /Which pallet/);
  await waitFor(() => expect(status(page).textContent).toBe("Loop closed"));
  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await page.findByRole("button", { name: /^Which pallet/ });
  const body = { id: "m", at: item.at ?? 0 };
  expect(changes()).toEqual([true, false].map((handled) =>
    ({ method: "PUT", url: "/api/me/open-loops/handled", body: { ...body, handled } })));
});

it("drops an open memory loop that another person closed", async () => {
  items = [loop("m", { status: "waiting", text: "Which pallet do we use?" })];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which pallet/ }));
  items = [];
  window.dispatchEvent(new Event("focus"));
  await gone(page, /Which pallet/);
});

it("says why a memory loop did not close", async () => {
  items = [loop("m")];
  closing([], (url) => url.endsWith("/handled") ? refused() : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which pallet/ }));
  fireEvent.click(page.getByRole("button", { name: "Close loop" }));
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t close loop. The agent is offline.");
});

const note = { m: { reply: { text: "The supplier sent two sizes.\n\nSam did not choose." } } };
const quotedNote = "> The supplier sent two sizes.\n>\n> Sam did not choose.";
const source = (href: string) => `From Orla’s memory: ${origin()}${href}`;
const mainSend = (message: string) => ({ method: "POST", url: "/api/agents/orla/messages",
  body: { sessionId: "durable-main", message, clientSendId: anyId } });

it.each([
  ["chat", "/chat/orla"],
  ["room", "/rooms/orchard"],
])("sends a reply to a waiting loop of a %s to Main with the quote, then closes the loop", async (opens, href) => {
  items = [loop("m", { place: { kind: "memory", opens }, href })];
  exchanges = note;
  closing();
  const page = start();
  await answer(page, /^Which pallet/, "The small one.");
  await gone(page, /Which pallet/);
  expect(changes()).toEqual([
    mainSend(`The small one.\n\n> **Question:** Which pallet do we use?\n>\n${quotedNote}\n\n${source(href)}`),
    // The gateway keeps the loop open when it had a close-or-keep question. A redirect and Close loop send no `reply`.
    { ...handledBody(loop("m"), true), body: { ...handledBody(loop("m"), true).body, reply: true } },
  ]);
});

it("keeps the text of a reply when the note cannot be read, and sends nothing", async () => {
  items = [loop("m")];
  closing([], (url) => url.startsWith("/api/me/open-loops/exchange") ? refused() : undefined);
  const page = start();
  await answer(page, /^Which pallet/, "The small one.");
  await waitFor(() => expect(page.getAllByRole("alert").map((alert) => alert.textContent).join(" "))
    .toContain("Couldn’t send to Orla."));
  expect(box().value).toBe("The small one.");
  expect(changes()).toEqual([]);
});

it("redirects a memory loop in a new thread that quotes it, and closes the loop", async () => {
  items = [loop("m", { text: "Pallet order" })];
  exchanges = note;
  dispatching();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Pallet order/ }));
  await page.findByText("Sam did not choose.");
  await waitFor(() => expect(picker().hasAttribute("disabled")).toBe(false));
  await waitFor(() => { fireEvent.click(picker()); within(root).getByRole("menuitemradio", { name: "Bram" }); });
  fireEvent.click(page.getByRole("menuitemradio", { name: "Bram" }));
  expect(page.getByText("Starts a new thread with Bram and quotes this loop.")).toBeTruthy();
  type(box("Bram"), "Take this.");
  press("Enter");
  await gone(page, /Pallet order/);
  expect(threadBody().message).toBe(
    `Take this.\n\n> **Question:** Pallet order\n>\n${quotedNote}\n\n${source("/chat/orla")}`);
  expect(threadPosts()[0]!.url).toBe("/api/agents/bram/threads");
  expect(changes().at(-1)).toEqual(handledBody(loop("m"), true));
});

const atPhone = () => {
  window.matchMedia = vi.fn((query: string) => ({ matches: query === "(max-width: 768px)",
    addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
};
const fullItem = () => within(root).queryByRole("dialog") as HTMLElement | null;
const inFull = () => within(fullItem()!);
const back = () => inFull().getByRole("button", { name: "Back to the list" });
const step = (name: "Previous" | "Next") => inFull().getByRole("button", { name }) as HTMLButtonElement;

it("opens an item full screen at phone width, with its head, exchange and links, and goes back to its row", async () => {
  atPhone();
  atMonday();
  items = [ask(1), ask(2)];
  exchanges["q_1"] = exchange("I counted the crates.", ask(1).at);
  routes();
  const page = start();
  const first = await page.findByRole("button", { name: /^Question 1\?/ });
  fireEvent.click(first);
  expect(page.getByRole("dialog", { name: "Question 1?" })).toBeTruthy();
  expect(inFull().getByText("1 of 2")).toBeTruthy();
  expect(document.activeElement).toBe(back());
  // The row below stays closed, so the list keeps its height.
  expect(first.getAttribute("aria-expanded")).toBe("false");
  expect(first.textContent).toBe("Question 1?Orla19 d");
  await inFull().findByText("I counted the crates.");
  expect(fullItem()!.textContent).toMatch(/Orla.*Main, 19 days ago.*How many crates\?.*I counted the crates\..*Question 1\?/s);
  expect(inFull().queryByRole("heading")).toBeNull();
  expect(inFull().getByRole("link", { name: "Open chat" }).getAttribute("href")).toBe("/chat/orla");
  expect(inFull().getAllByRole("button", { name: "Mark handled" })).toHaveLength(1);
  expect(box().placeholder).toBe("Reply to Orla");

  fireEvent.click(back());
  expect(fullItem()).toBeNull();
  expect(document.activeElement).toBe(first);
});

it("keeps the focus in the full-screen reply box while I type and when the list is read again", async () => {
  atPhone();
  items = [main, roomReply];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  box().focus();
  type(box(), "G");
  expect(document.activeElement).toBe(box());
  items = [{ ...main, text: "Thirteen crates." }, roomReply];
  listRead();
  await waitFor(() => expect(page.getByRole("dialog", { name: "Thirteen crates." })).toBeTruthy());
  expect(document.activeElement).toBe(box());
});

it("goes through one section with Previous and Next, keeps the read reply and the unsent text", async () => {
  atPhone();
  items = [main, roomReply, quiet];
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  exchanges["i-room"] = exchange("Use the large crates.", roomReply.at, 7);
  routes();
  const page = start();
  const first = await page.findByRole("button", { name: /^Twelve crates/ });
  fireEvent.click(first);
  expect(inFull().getByText("1 of 2")).toBeTruthy();
  expect(step("Previous").disabled).toBe(true);
  type(box(), "Later.");
  await waitFor(() => expect(agentMarks()).toHaveLength(1));
  // The server no longer lists the read reply. It stays until the list shows again.
  items = [roomReply, quiet];
  listRead();
  step("Next").focus();
  fireEvent.click(step("Next"));
  expect(page.getByRole("dialog", { name: roomReply.text })).toBeTruthy();
  expect(inFull().getByText("2 of 2")).toBeTruthy();
  // The button that went off gives the focus to Back. The section ends here: no quiet thread follows.
  expect(step("Next").disabled).toBe(true);
  expect(document.activeElement).toBe(back());
  await waitFor(() => expect(writes).toContainEqual({ url: "/api/rooms/orchard/threads/th_1/read", body: { seq: 7 } }));
  step("Previous").focus();
  fireEvent.click(step("Previous"));
  expect(page.getByRole("dialog", { name: main.text })).toBeTruthy();
  expect(box().value).toBe("Later.");
  expect(document.activeElement).toBe(back());
  fireEvent.click(step("Next"));
  fireEvent.click(step("Previous"));
  // The unsent text stays after Back, and the row with it stays in the list.
  fireEvent.click(back());
  fireEvent.click(page.getByRole("button", { name: /^Twelve crates/ }));
  expect(box().value).toBe("Later.");
  type(box(), "");
  fireEvent.click(back());
  expect(page.queryByRole("button", { name: /^Twelve crates/ })).toBeNull();
  expect(page.queryByRole("button", { name: /^Use the large crates/ })).toBeNull();
});

it("closes from the top bar, shows the list after each close, and takes it all back with Undo", async () => {
  atPhone();
  items = [main, roomReply];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  const openItem = async (name: RegExp) => {
    fireEvent.click(await page.findByRole("button", { name }));
    await waitFor(() => expect(fullItem()).toBeTruthy());
  };
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  await waitFor(() => expect(fullItem()).toBeNull());
  focusedClosed(row(page, /^Use the large crates/));
  // The message with Undo is inside the next dialog that the user opens. Control Z works from it, and E does not.
  await openItem(/^Use the large crates/);
  expect(inFull().getByRole("button", { name: "Undo" })).toBeTruthy();
  press("e");
  press("z", { ctrlKey: true });
  await waitFor(() => expect(page.getByRole("dialog", { name: main.text })).toBeTruthy());
  expect(document.activeElement).toBe(back());
  expect(changes()).toEqual([handledBody(main, true), handledBody(main, false)]);
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  await waitFor(() => expect(fullItem()).toBeNull());

  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: main.text })).toBeTruthy());
  expect(document.activeElement).toBe(back());
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  await waitFor(() => expect(fullItem()).toBeNull());

  // Close both: the section is empty. Undo opens the last closed item again.
  await openItem(/^Use the large crates/);
  closing([{ id: "th_1", closed: false, generation: 1 }]);
  fireEvent.click(inFull().getByRole("button", { name: /^(Close thread|Mark handled)$/ }));
  await waitFor(() => expect(fullItem()).toBeNull());
  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: roomReply.text })).toBeTruthy());
  expect(document.activeElement).toBe(back());
});

it("redirects from the full-screen item with the requests of desktop", async () => {
  atPhone();
  items = [ladder];
  dispatching();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Ladder repair/ }));
  type(box(), "Please take this.");
  await waitFor(() => expect(picker().hasAttribute("disabled")).toBe(false));
  fireEvent.click(picker());
  // Escape closes the picker only, then goes back.
  press("Escape");
  expect(page.queryByRole("menu")).toBeNull();
  expect(fullItem()).toBeTruthy();
  pickAgent("Orla", "Bram");
  press("Enter");
  await waitFor(() => expect(changes().map(({ url }) => url)).toContain("/api/agents/bram/threads"));
  await waitFor(() => expect(fullItem()).toBeNull());
});

it("keeps a full-screen item whose row is not in the list, and goes back to what shows it", async () => {
  atPhone();
  atMonday();
  items = Array.from({ length: 11 }, (_, i) => question(i + 1, (20 - i) * day));
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 10\?/ }));
  fireEvent.click(step("Next"));
  expect(page.getByRole("dialog", { name: "Question 11?" })).toBeTruthy();
  expect(inFull().getByText("11 of 11")).toBeTruthy();
  // The list did not change its height.
  expect(page.queryByRole("button", { name: /^Question 11\?/ })).toBeNull();
  press("Escape");
  expect(fullItem()).toBeNull();
  expect(document.activeElement).toBe(page.getByRole("button", { name: "Show 1 more" }));
});

it("follows the visual viewport, so the reply box stays above the on-screen keyboard", async () => {
  atPhone();
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  expect(fullItem()!.style.height).toBe("800px");
  Object.assign(viewport, { height: 460, offsetTop: 40 });
  viewport.dispatchEvent(new Event("resize"));
  expect(fullItem()!.style.height).toBe("460px");
  expect(fullItem()!.style.top).toBe("40px");
});

it.each([
  ["a memory loop that waits", { id: "i-mem", type: "loop", status: "waiting", agent: orla,
    place: { kind: "memory", opens: "chat" }, text: "Which jars go first?", href: "/chat/orla" },
  "From memory, no date stored", "Open chat", "Close loop"],
  ["a posted item with a source", { id: "i-post", type: "question", status: "waiting", agent: orla, key: "k1",
    place: { kind: "none" }, text: "Approve the order?", at: now - 12 * min, href: "/open-loops",
    source: { url: "https://example.test/orders/7", title: "Order 7" } },
  "Order 7, 12 minutes ago", "Open Order 7", "Mark handled"],
  ["a room item", { ...roomReply }, "OrchardCrate sizes, 1 hour ago", "Open thread", "Close thread"],
])("opens %s full screen with its head, link and close word", async (_name, item, head, link, closeName) => {
  atNow();
  atPhone();
  items = [item];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: new RegExp("^(Orla|Bram|" + item.text.slice(0, 8) + ")") }));
  expect(fullItem()!.querySelector(".open-loops-who")!.textContent).toBe(item.agent.name + head);
  expect(inFull().getByRole("link", { name: link })).toBeTruthy();
  expect(inFull().getByRole("button", { name: closeName })).toBeTruthy();
  expect(inFull().queryByRole("heading", { name: item.text }) !== null).toBe(item.type === "loop");
});

it("puts its title and New task in the top bar at phone width", async () => {
  atPhone();
  items = [ladder];
  routes();
  const page = start();
  await page.findByRole("button", { name: /^Ladder repair/ });
  const bar = within(root.querySelector<HTMLElement>(".shell-toolbar")!);
  expect(bar.getByRole("heading", { name: "Open loops" })).toBeTruthy();
  expect(page.getAllByRole("button", { name: "New task" })).toHaveLength(1);
  fireEvent.click(bar.getByRole("button", { name: "New task" }));
  expect(taskBox()).toBeTruthy();
});

it("keeps the order of loops without a date while I go through them", async () => {
  atPhone();
  items = ["Jars", "Lids", "Labels"].map((text) => ({ id: "i-" + text, type: "loop", status: "waiting", agent: orla,
    place: { kind: "memory", opens: "chat" }, text, href: "/chat/orla" }));
  routes();
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 3" });
  fireEvent.click(page.getByRole("button", { name: /^Jars/ }));
  for (const [name, position] of [["Jars", "1 of 3"], ["Lids", "2 of 3"], ["Labels", "3 of 3"]]) {
    expect(page.getByRole("dialog", { name })).toBeTruthy();
    expect(inFull().getByText(position!)).toBeTruthy();
    fireEvent.click(step("Next"));
  }
});

it("lets a read reply go when the page gets wider", async () => {
  let narrow = true;
  const listeners = new Set<(event: { matches: boolean }) => void>();
  window.matchMedia = vi.fn((query: string) => ({
    get matches() { return narrow && query === "(max-width: 768px)"; },
    addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
  items = [main, roomReply];
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await waitFor(() => expect(agentMarks()).toHaveLength(1));
  items = [roomReply];
  listRead();
  fireEvent.click(step("Next"));
  narrow = false;
  listeners.forEach((listener) => listener({ matches: false }));
  expect(fullItem()).toBeNull();
  expect(page.getByRole("button", { name: /^Bram/, expanded: true })).toBeTruthy();
  expect(page.queryByRole("button", { name: /^Twelve crates/ })).toBeNull();
});

it("stays on the full-screen item for the Escape of a text composition", async () => {
  atPhone();
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  box().focus();
  press("Escape", { isComposing: true });
  press("Escape", { keyCode: 229 });
  expect(fullItem()).toBeTruthy();
});

it("opens the closed item again on Undo, also when I went to another one while it closed", async () => {
  atPhone();
  items = [main, roomReply];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  fireEvent.click(step("Next"));
  const undo = await within(root).findByRole("button", { name: "Undo" });
  // The other item stays open, and the message with Undo is inside its dialog.
  expect(page.getByRole("dialog", { name: roomReply.text })).toBeTruthy();
  expect(inFull().getByRole("button", { name: "Undo" })).toBe(undo);
  expect(document.activeElement).toBe(back());
  fireEvent.click(undo);
  await waitFor(() => expect(page.getByRole("dialog", { name: main.text })).toBeTruthy());
});

// Items of the linked gateway "homelab", as the relay names them.
const lab = "/api/relay/gateways/homelab";
const grug = { id: "grug@homelab", name: "Grug" };
const fromLab = <T extends object>(item: T) => ({ gateway: "homelab", ...item });
const farReply = fromLab({ id: "i-main@homelab", type: "reply", status: "new", agent: grug, place: { kind: "main" },
  text: "The backup is done.", at: now - 30 * min, href: "/chat/grug%40homelab" });
const farRun = fromLab({ id: "i-run@homelab", type: "run", status: "working", agent: grug, place: { kind: "main" },
  text: "Sweep the logs", at: now - min, href: "/chat/grug%40homelab" });
const farQuiet = fromLab({ id: "i-quiet@homelab", type: "thread", status: "quiet", agent: grug,
  place: { kind: "thread", thread: { id: "th_2", title: "Disk cleanup" } },
  text: "Disk cleanup", at: now - 60 * 24 * 60 * min, href: "/chat/grug%40homelab?thread=th_2" });
const farQuestion = fromLab({ id: "q_1@homelab", type: "question", status: "waiting", agent: grug,
  place: { kind: "main" }, text: "Which disk?", at: now - 3 * 60 * min, href: "/chat/grug%40homelab" });
const localQuestion = { id: "q_1", type: "question", status: "waiting", agent: orla, place: { kind: "main" },
  text: "Which crate?", at: now - 2 * 60 * min, href: "/chat/orla" };

/** What the linked gateway answers, and each call with a body or a change. */
let far: { items: unknown; status: number; error?: string; held?: Promise<void> };
let linkNames: string[];
let outgoing: { method: string; url: string; body: unknown }[];
let custom: Record<string, () => Response | Promise<Response>>;
let farReads: number;

function linked(items: unknown[]) {
  far = { items, status: 200 };
  linkNames = ["homelab"];
  outgoing = [];
  custom = {};
  farReads = 0;
  routes((url, init) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") outgoing.push({ method, url, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
    if (custom[`${method} ${url}`]) return custom[`${method} ${url}`]!();
    if (url === "/api/relay/gateways") return Response.json({ gateways: linkNames.map((name) => ({ name })) });
    if (url === `${lab}/api/me/open-loops`) {
      farReads++;
      // A held answer says what the gateway had when the read came.
      const answer = far.status === 200 ? Response.json({ items: far.items, questionCheck: false })
        : Response.json({ error: far.error ?? "no" }, { status: far.status });
      return far.held ? far.held.then(() => answer) : answer;
    }
    if (url.startsWith(`${lab}/api/me/open-loops/exchange?id=`)) {
      return Response.json(exchanges["homelab/" + url.split("=")[1]] ?? {});
    }
    return undefined;
  });
}

it("shows linked and local items in one order, also with equal raw IDs", async () => {
  atNow();
  items = [localQuestion, main, roomReply, run, quiet];
  linked([farQuestion, farReply, farRun, farQuiet]);
  const page = start();
  expect(rows(await page.findByRole("region", { name: "Waiting for you 2" })))
    .toEqual(["Which disk?Grug3 h", "Which crate?Orla2 h"]);
  expect(rows(page.getByRole("region", { name: "New replies 3" }))).toEqual([
    "Twelve crates.Orla12 min", "The backup is done.Grug30 min", "Use the large crates.Bram inOrchardCrate sizes1 h",
  ]);
  fireEvent.click(page.getByRole("button", { name: "Grug and Bram are working" }));
  expect([...root.querySelectorAll(".open-loops-line p:first-child")].map((line) => line.textContent))
    .toEqual(["Sweep the logs", "Count the jars"]);
  // No quiet item of either gateway.
  expect(page.queryByText("Disk cleanup")).toBeNull();
  expect(page.queryByText("Ladder repair")).toBeNull();
});

it("shows the local items at once, and waits with the header line for each linked gateway", async () => {
  items = [main];
  linked([farQuestion]);
  let release!: () => void;
  far.held = new Promise<void>((resolve) => { release = resolve; });
  const page = start();
  await page.findByRole("region", { name: "New replies 1" });
  expect(page.getByText("Reading your agents’ chats")).toBeTruthy();
  expect(page.queryByText("No agent is waiting for you.")).toBeNull();
  release();
  await page.findByRole("region", { name: "Waiting for you 1" });
  expect(page.queryByText("Reading your agents’ chats")).toBeNull();
});

const grugAgent = "/api/agents/grug%40homelab";
const openThread = (id: string) => [{ id, closed: false, generation: 4 }];
const anId = expect.stringMatching(/.+/);
const post = (url: string, body?: object) => ({ method: "POST", url, body });
const handledOnLab = (id: string, at: number, handled = true, more?: object) =>
  ({ method: "PUT", url: `${lab}/api/me/open-loops/handled`, body: { id, at, handled, ...more } });
// The read marks are not what these tests are about.
const acts = () => outgoing.filter(({ url }) => !url.endsWith("/read") && url !== "/api/me/agent-read");

it("replies to a linked question in its chat, then marks it handled on its gateway with the raw ID", async () => {
  items = [];
  linked([farQuestion]);
  exchanges["homelab/q_1"] = exchange("The old disk is full.", farQuestion.at as number);
  const page = start();
  await answer(page, /^Which disk/, "The new one.", "Grug");
  await waitFor(() => expect(acts()).toEqual([
    post(`${grugAgent}/messages`, { sessionId: "durable-main", clientSendId: anId, message: "The new one." }),
    handledOnLab("q_1", farQuestion.at as number),
  ]));
});

it("closes a linked item without a thread on its gateway, and Undo puts it back", async () => {
  items = [];
  linked([farReply]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Mark handled: The backup is done." }));
  fireEvent.click(await page.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(acts()).toEqual([
    handledOnLab("i-main", farReply.at as number), handledOnLab("i-main", farReply.at as number, false),
  ]));
});

it("closes and reopens a linked thread with the agent routes", async () => {
  items = [];
  linked([{ ...farQuiet, type: "reply", status: "new", id: "i-other@homelab", text: "Old logs",
    place: { kind: "thread", thread: { id: "th_3", title: "Old logs" } } }]);
  custom[`GET ${grugAgent}/threads`] = () => Response.json(openThread("th_3"));
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Close thread: Old logs" }));
  fireEvent.click(await page.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(acts()).toEqual([
    post(`${grugAgent}/threads/th_3/close`, { generation: 4 }), post(`${grugAgent}/threads/th_3/reopen`, {}),
  ]));
});

const farRoom = fromLab({ id: "q_r@homelab", type: "question", status: "waiting", agent: grug,
  place: { kind: "room-thread", room: { id: "shed@homelab", name: "Shed" }, thread: { id: "th_9", title: "Paint" } },
  text: "Which paint?", at: now - 20 * min, href: "/rooms/homelab/shed?thread=th_9" });
// An agent of this computer in a room of the linked gateway keeps its local ID.
const myAgentThere = { ...farRoom, id: "q_m@homelab", agent: orla, text: "Which brush?" };

it.each([["a linked agent", farRoom, "Grug", "q_r", "@grug Green."], ["a local agent", myAgentThere, "Orla", "q_m", "@orla Green."]])(
  "replies to %s in a linked room thread with its raw ID in the mention", async (_name, item, agent, id, message) => {
    items = [];
    linked([item]);
    const page = start();
    await answer(page, /^Which/, "Green.", agent);
    await waitFor(() => expect(acts()).toEqual([
      post(`${lab}/api/rooms/shed/threads/th_9/messages`, { clientSendId: anId, message }),
      handledOnLab(id, item.at as number),
    ]));
  });

it("closes a linked room thread through its gateway, reopens it with no body and marks it read there", async () => {
  items = [];
  linked([farRoom]);
  exchanges["homelab/q_r"] = exchange("Two colours are left.", farRoom.at as number, 7);
  const [roomThread] = openThread("th_9").map((entry) => ({ ...entry, participants: [], workingAgents: [] }));
  custom[`GET ${lab}/api/rooms/shed/threads`] = () => Response.json({ items: [roomThread] });
  for (const act of ["close", "reopen"]) {
    custom[`POST ${lab}/api/rooms/shed/threads/th_9/${act}`] = () => Response.json(roomThread);
  }
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which paint/ }));
  await waitFor(() => expect(outgoing).toContainEqual(
    { method: "PUT", url: `${lab}/api/rooms/shed/threads/th_9/read`, body: { seq: 7 } }));
  fireEvent.click(page.getByRole("button", { name: "Close thread: Which paint?" }));
  fireEvent.click(await page.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(acts()).toEqual([
    post(`${lab}/api/rooms/shed/threads/th_9/close`, { generation: 4 }),
    post(`${lab}/api/rooms/shed/threads/th_9/reopen`),
    handledOnLab("q_r", farRoom.at as number, false),
  ]));
});

it("saves the new thread of a linked posted item on its own gateway", async () => {
  items = [];
  linked([fromLab({ id: "q_p@homelab", type: "question", status: "waiting", agent: grug, place: { kind: "none" },
    text: "Which gate?", at: now - 5 * min, href: "/chat/grug%40homelab", key: "ORC-7" })]);
  const page = start();
  await answer(page, /^Which gate/, "North.", "Grug");
  await waitFor(() => expect(acts()).toEqual([
    post(`${grugAgent}/threads`, { clientSendId: anId, message: expect.stringContaining("North.") }),
    handledOnLab("q_p", now - 5 * min, true, { thread: anId }),
  ]));
});

const noAnswer = "The gateway “homelab” did not answer.";
const relayFailure = (code: string, status: number) => () => Response.json({ error: code, gateway: "homelab" }, { status });

it.each([
  ["gateway_offline", relayFailure("gateway_offline", 502)],
  ["remote_timeout", relayFailure("remote_timeout", 504)],
  ["a time limit of the page", () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))],
])("names the gateway when a reply fails with %s, keeps the text and retries with the same send ID", async (_name, fail) => {
  items = [];
  linked([farQuestion]);
  custom[`POST ${grugAgent}/messages`] = fail;
  const page = start();
  await answer(page, /^Which disk/, "The new one.", "Grug");
  await page.findByText(noAnswer);
  expect(box("Grug").value).toBe("The new one.");
  expect(root.textContent).not.toMatch(/gateway_offline|remote_timeout|timed out/);
  delete custom[`POST ${grugAgent}/messages`];
  press("Enter");
  await waitFor(() => expect(acts()).toHaveLength(3));
  expect((acts()[0]!.body as { clientSendId: string }).clientSendId).toBe((acts()[1]!.body as { clientSendId: string }).clientSendId);
});

it("names the gateway when a room reply, a close and an undo fail", async () => {
  items = [];
  linked([farRoom]);
  custom[`POST ${lab}/api/rooms/shed/threads/th_9/messages`] = relayFailure("gateway_offline", 502);
  custom[`GET ${lab}/api/rooms/shed/threads`] = relayFailure("gateway_offline", 502);
  const page = start();
  await answer(page, /^Which paint/, "Green.", "Grug");
  await page.findByText(noAnswer);
  fireEvent.click(page.getByRole("button", { name: "Close thread: Which paint?" }));
  await waitFor(() => expect(root.textContent).toContain(`Couldn’t close thread. ${noAnswer}`));
});

it("names the gateway when the undo of a linked close fails", async () => {
  items = [];
  linked([farReply]);
  const page = start();
  const circle = await page.findByRole("button", { name: "Mark handled: The backup is done." });
  fireEvent.click(circle);
  const undo = await page.findByRole("button", { name: "Undo" });
  custom[`PUT ${lab}/api/me/open-loops/handled`] = relayFailure("remote_timeout", 504);
  fireEvent.click(undo);
  await waitFor(() => expect(page.getByRole("alert").textContent).toBe(`Couldn’t undo. ${noAnswer}`));
});

const myOrla = { id: "orla", name: "Orla", durable: true };
const farGrug = { id: "grug@homelab", name: "Grug", durable: true, gateway: "homelab" };
const farOrla = { id: "orla@homelab", name: "Orla", durable: true, gateway: "homelab" };
const agentList = (...list: object[]) => { custom["GET /api/agents"] = () => Response.json(list); };
const choices = async (from: string) => {
  await waitFor(() => expect(picker(from).hasAttribute("disabled")).toBe(false));
  fireEvent.click(picker(from));
  return within(root).getAllByRole("menuitemradio").map((item) => item.textContent);
};
const openTask = () => fireEvent.click(newTaskButton());

it("offers a linked agent only when its gateway gave its list, with a mark when two agents share a name", async () => {
  items = [localQuestion];
  linked([farQuestion]);
  agentList(myOrla, farGrug, farOrla, { id: "iris@old", name: "Iris", durable: true, gateway: "old" });
  linkNames = ["homelab", "old"];
  custom["GET /api/relay/gateways/old/api/me/open-loops"] = () => Response.json({ error: "Not found" }, { status: 404 });
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 2" });
  openTask();
  expect(await choices("Orla")).toEqual(["Orla", "Grug", "Orla@homelab"]);
  fireEvent.click(within(root).getByRole("menuitemradio", { name: /Orla@homelab/ }));
  expect(picker("Orla @homelab").textContent).toBe("To Orla@homelab");
});

it("reads the agents again when a gateway answers and the page has none of its agents", async () => {
  items = [localQuestion];
  linked([farQuestion]);
  far.status = 502;
  agentList(myOrla);
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 1" });
  openTask();
  expect(await choices("Orla")).toEqual(["Orla"]);
  press("Escape");
  agentList(myOrla, farGrug);
  far.status = 200;
  listRead();
  await page.findByRole("region", { name: "Waiting for you 2" });
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === "/api/agents").length)
    .toBeGreaterThan(1));
  await choices("Orla");
  await waitFor(() => expect(within(root).getAllByRole("menuitemradio").map((item) => item.textContent))
    .toEqual(["Orla", "Grug"]));
});

it("starts a task with a linked agent on its gateway", async () => {
  items = [];
  linked([]);
  agentList(myOrla, farGrug);
  const page = start();
  await page.findByText("No agent is waiting for you.");
  openTask();
  await choices("Orla");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Grug" }));
  type(taskBox()!, "Sweep the shed.");
  press("Enter");
  await waitFor(() => expect(acts()).toEqual([
    post(`${grugAgent}/threads`, { clientSendId: anId, message: "Sweep the shed." }),
  ]));
});

it("redirects a local item to a linked agent, and a linked item to a local agent", async () => {
  items = [localQuestion];
  linked([farQuestion]);
  agentList(myOrla, farGrug);
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 2" });
  fireEvent.click(page.getByRole("button", { name: /^Which crate/ }));
  type(box(), "Take this.");
  await choices("Orla");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Grug" }));
  type(box("Grug"), "Take this.");
  press("Enter");
  await waitFor(() => expect(acts()).toEqual([
    post(`${grugAgent}/threads`, { clientSendId: anId, message: expect.stringContaining(`${origin()}/chat/orla`) }),
    { method: "PUT", url: "/api/me/open-loops/handled", body: { id: "q_1", at: localQuestion.at, handled: true } },
  ]));
  outgoing = [];
  // The user opens the linked item, the next one of the section.
  await waitFor(() => expect(within(root).queryByRole("textbox")).toBeNull());
  fireEvent.click(document.activeElement!);
  await waitFor(() => expect(box("Grug")).toBeTruthy());
  await choices("Grug");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Orla" }));
  type(box(), "You take it.");
  press("Enter");
  await waitFor(() => expect(acts()).toEqual([
    post("/api/agents/orla/threads", { clientSendId: anId, message: expect.stringContaining(`${origin()}/chat/grug%40homelab`) }),
    handledOnLab("q_1", farQuestion.at as number),
  ]));
});

it("names the gateway of the chosen agent when a redirect to it fails", async () => {
  items = [localQuestion];
  linked([]);
  agentList(myOrla, farGrug);
  custom[`POST ${grugAgent}/threads`] = relayFailure("gateway_offline", 502);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which crate/ }));
  await choices("Orla");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Grug" }));
  type(box("Grug"), "Take this.");
  press("Enter");
  await page.findByText(noAnswer);
});

const farItem = (name: string) => ({ ...farReply, id: `i-${name}@homelab`, agent: { id: `${name.toLowerCase()}@homelab`, name },
  text: `${name} is done.` });
const notes = () => [...root.querySelectorAll(".open-loops-away")].map((note) => note.querySelector("[role=status]")!.textContent);
const tryAgain = () => within(root).getByRole("button", { name: "Try again" });
const failLab = (status = 502, error = "gateway_offline") => { far.status = status; far.error = error; listRead(); };

it("names a gateway that does not answer, shows the rest, and Try again brings its items back", async () => {
  items = [main];
  linked([farQuestion]);
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 1" });
  expect(notes()).toEqual([]);
  failLab();
  await waitFor(() => expect(notes()).toEqual([
    "The gateway “homelab” did not answer. Grug’s items are missing from this list.",
  ]));
  expect(page.queryByRole("region", { name: /Waiting for you/ })).toBeNull();
  expect(page.getByRole("region", { name: "New replies 1" })).toBeTruthy();
  expect(page.getByText("No agent is waiting for you.")).toBeTruthy();

  let release!: () => void;
  far.held = new Promise<void>((resolve) => { release = resolve; });
  const button = tryAgain();
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(button);
  const reads = farReads;
  fireEvent.click(button);
  expect(farReads).toBe(reads);
  // A screen reader hears a failed try again: the text goes and comes back.
  const heard: string[] = [];
  const live = root.querySelector(".open-loops-away [role=status]")!;
  new MutationObserver(() => heard.push(live.textContent!)).observe(live, { childList: true, characterData: true, subtree: true });
  release();
  far.held = undefined;
  await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
  await waitFor(() => expect(heard.at(-1)).toMatch(/did not answer/));
  expect(heard).toContain("");

  // The reads of every 15 seconds say nothing.
  heard.length = 0;
  const before = farReads;
  listRead();
  await waitFor(() => expect(farReads).toBeGreaterThan(before));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(heard).toEqual([]);

  far.status = 200;
  button.focus();
  fireEvent.click(button);
  await page.findByRole("region", { name: "Waiting for you 1" });
  expect(notes()).toEqual([]);
  expect(document.activeElement).toBe(page.getByRole("button", { name: /^Which disk/ }));
});

it("says that a gateway without the list needs an update", async () => {
  items = [main];
  linked([]);
  far.status = 404;
  const page = start();
  await waitFor(() => expect(notes()).toEqual([
    "The gateway “homelab” needs an update. Its items are missing from this list.",
  ]));
  expect(page.getByRole("button", { name: "Try again" })).toBeTruthy();
});

it.each([
  ["two agents", ["Grug", "Iris"], "The items of Grug and Iris are missing from this list."],
  ["three agents", ["Grug", "Iris", "Jony"], "The items of Grug, Iris and Jony are missing from this list."],
  ["four agents", ["Grug", "Iris", "Jony", "Pom"], "Its items are missing from this list."],
])("names the missing items of %s", async (_name, agents, line) => {
  items = [];
  linked(agents.map(farItem));
  const page = start();
  await page.findByRole("region", { name: `New replies ${agents.length}` });
  failLab();
  await waitFor(() => expect(notes()).toEqual([`The gateway “homelab” did not answer. ${line}`]));
});

it("shows the note for an answer that is not a list", async () => {
  items = [main];
  linked("nothing" as unknown as unknown[]);
  start();
  await waitFor(() => expect(notes()).toHaveLength(1));
});

it.each([["unknown_gateway", 404], ["relay_unavailable", 403]])(
  "shows no note when the relay answers %s", async (code, status) => {
    items = [main];
    linked([farQuestion]);
    const page = start();
    await page.findByRole("region", { name: "Waiting for you 1" });
    failLab(status, code);
    await gone(page, /Which disk/);
    expect(notes()).toEqual([]);
  });

it("removes a gateway that is not linked any more, with its items and its note", async () => {
  items = [main];
  linked([farQuestion]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which disk/ }));
  type(box("Grug"), "Not sent.");
  linkNames = [];
  forgetGatewayList();
  listRead();
  await gone(page, /Which disk/);
  expect(notes()).toEqual([]);
  expect(page.queryByRole("textbox")).toBeNull();
});

it("keeps the known gateways when the read of the links fails", async () => {
  items = [main];
  linked([farQuestion]);
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 1" });
  custom["GET /api/relay/gateways"] = () => Response.json({}, { status: 500 });
  forgetGatewayList();
  far.items = [{ ...farQuestion, text: "Which tape?" }];
  listRead();
  await page.findByRole("button", { name: /^Which tape/ });
});

const farMemory = fromLab({ id: "m_1@homelab", type: "loop", status: "waiting", agent: grug,
  place: { kind: "memory", opens: "chat" }, text: "Which tape?", href: "/chat/grug%40homelab" });

it.each([["a question", farQuestion, "q_1"], ["a memory loop", farMemory, "m_1"]])(
  "keeps the open %s and its text when its gateway goes away, and names the gateway on send", async (_name, item, id) => {
    items = [main];
    linked([item]);
    exchanges["homelab/" + id] = { reply: { text: "A note.", at: now } };
    const page = start();
    fireEvent.click(await page.findByRole("button", { name: /^Which/ }));
    await page.findByText("A note.");
    type(box("Grug"), "Half a thought");
    failLab();
    await waitFor(() => expect(notes()).toHaveLength(1));
    expect(box("Grug").value).toBe("Half a thought");
    custom[`POST ${grugAgent}/messages`] = relayFailure("gateway_offline", 502);
    press("Enter");
    await page.findByText(noAnswer);
    expect(box("Grug").value).toBe("Half a thought");
  });

it("keeps a closed row with unsent text when its gateway goes away, and no other row of it", async () => {
  items = [];
  linked([farQuestion, farReply]);
  const page = start();
  const row = await page.findByRole("button", { name: /^Which disk/ });
  fireEvent.click(row);
  type(box("Grug"), "Half a thought");
  fireEvent.click(row);
  failLab();
  await gone(page, /The backup is done/);
  expect(page.getByRole("button", { name: /^Which disk/ })).toBeTruthy();
});

it("keeps a closed linked item hidden until a later read of its own gateway", async () => {
  items = [main];
  linked([farReply]);
  const page = start();
  await page.findByRole("region", { name: "New replies 2" });
  let release!: () => void;
  far.held = new Promise<void>((resolve) => { release = resolve; });
  listRead();
  await waitFor(() => expect(farReads).toBe(2));
  fireEvent.click(page.getByRole("button", { name: "Mark handled: The backup is done." }));
  await gone(page, /The backup is done/);
  // The gateway has no handled item in its later lists.
  far.items = [];
  items = [{ ...main, text: "Thirteen crates." }];
  listRead();
  await page.findByRole("button", { name: /^Thirteen crates/ });
  expect(page.queryAllByRole("button", { name: /The backup is done/ })).toHaveLength(0);
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(page.queryAllByRole("button", { name: /The backup is done/ })).toHaveLength(0);
});

it("does not close a linked memory loop when only this gateway answers", async () => {
  items = [main];
  linked([farMemory]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which tape/ }));
  far.held = new Promise<void>(() => {});
  items = [{ ...main, text: "Thirteen crates." }];
  listRead();
  await page.findByRole("button", { name: /^Thirteen crates/ });
  expect(page.getByRole("button", { name: /^Which tape/ }).getAttribute("aria-expanded")).toBe("true");
});

it("checks the closed threads of one gateway without waiting for a slow one", async () => {
  items = [{ ...localQuestion, place: { kind: "thread", thread: { id: "th_1", title: "Crates" } } }];
  linked([farRoom]);
  custom[`GET ${lab}/api/rooms/shed/threads`] = () => new Promise<Response>(() => {});
  custom["GET /api/agents/orla/threads"] = () => Response.json([{ id: "th_1", closed: true, generation: 1 }]);
  const page = start();
  await page.findByRole("button", { name: "Mark handled: Which crate?" });
});

it("opens a linked item full screen, and keeps it with its text when its gateway goes away", async () => {
  atPhone();
  items = [localQuestion];
  linked([farQuestion, { ...farQuestion, id: "q_2@homelab", text: "Which tape?", at: now - 90 * min }]);
  exchanges["homelab/q_1"] = { reply: { text: "The old disk is full.", at: now } };
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 3" });
  fireEvent.click(page.getByRole("button", { name: /^Which disk/ }));
  await page.findByText("The old disk is full.");
  expect(inFull().getByText("1 of 3")).toBeTruthy();
  type(box("Grug"), "The new one.");
  failLab();
  await waitFor(() => expect(inFull().getByText("1 of 2")).toBeTruthy());
  expect(inFull().getByText("The old disk is full.")).toBeTruthy();
  expect(inFull().queryByText(/did not answer/)).toBeNull();
  custom[`POST ${grugAgent}/messages`] = relayFailure("remote_timeout", 504);
  fireEvent.click(inFull().getByRole("button", { name: "Send" }));
  await waitFor(() => expect(inFull().getByRole("alert").textContent).toContain(noAnswer));
  expect(box("Grug").value).toBe("The new one.");
  fireEvent.click(step("Next"));
  expect(inFull().getByText("2 of 2")).toBeTruthy();
  fireEvent.click(back());
  expect(notes()).toHaveLength(1);
  expect(page.getByRole("button", { name: /^Which disk/ })).toBeTruthy();
});

const unlink = () => { linkNames = []; forgetGatewayList(); listRead(); };
function held() {
  let release!: (response: Response) => void;
  const answer = new Promise<Response>((resolve) => { release = resolve; });
  return { answer: () => answer, release };
}

it("survives the end of a link while a send to it runs", async () => {
  items = [main];
  linked([farQuestion]);
  const send = held();
  custom[`POST ${grugAgent}/messages`] = send.answer;
  const errors: unknown[] = [];
  const failed = (event: PromiseRejectionEvent | { reason: unknown }) => errors.push(event.reason);
  process.on("unhandledRejection", failed);
  const page = start();
  await answer(page, /^Which disk/, "The new one.", "Grug");
  unlink();
  await gone(page, /Which disk/);
  send.release(Response.json({ status: "accepted" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  process.off("unhandledRejection", failed);
  expect(errors).toEqual([]);
});

it("takes the agents of an ended link out of the picker, and keeps a chosen one for the user to change", async () => {
  items = [];
  linked([]);
  agentList(myOrla, farGrug);
  const page = start();
  await page.findByText("No agent is waiting for you.");
  openTask();
  await choices("Orla");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Grug" }));
  type(taskBox()!, "Sweep the shed.");
  custom[`POST ${grugAgent}/threads`] = () => Response.json({ error: "unknown_gateway" }, { status: 404 });
  unlink();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(await choices("Grug")).toEqual(["Orla"]);
  press("Escape");
  fireEvent.keyDown(taskBox()!, { key: "Enter" });
  await page.findByText(noAnswer);
});

it("keeps Try again off until its own read ends, also with a read that ran already", async () => {
  items = [];
  linked([farQuestion]);
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 1" });
  failLab();
  await waitFor(() => expect(notes()).toHaveLength(1));
  const background = held();
  const own = held();
  const reads = [background, own];
  custom[`GET ${lab}/api/me/open-loops`] = () => reads.shift()!.answer();
  listRead();
  await waitFor(() => expect(reads).toHaveLength(1));
  fireEvent.click(tryAgain());
  background.release(Response.json({ error: "gateway_offline" }, { status: 502 }));
  await waitFor(() => expect(reads).toHaveLength(0));
  expect(tryAgain().getAttribute("aria-disabled")).toBe("true");
  own.release(Response.json({ error: "gateway_offline" }, { status: 502 }));
  await waitFor(() => expect(tryAgain().getAttribute("aria-disabled")).toBeNull());
});

it("does not put an item of an ended link back with a late Undo", async () => {
  items = [main];
  linked([farReply]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Mark handled: The backup is done." }));
  const undo = held();
  const button = await page.findByRole("button", { name: "Undo" });
  custom[`PUT ${lab}/api/me/open-loops/handled`] = undo.answer;
  fireEvent.click(button);
  unlink();
  // The activity event waits a moment before it reads.
  await new Promise((resolve) => setTimeout(resolve, 400));
  undo.release(Response.json({ ok: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(page.queryAllByRole("button", { name: /The backup is done/ })).toHaveLength(0);
});

it("sends the same requests from the full-screen item of a phone", async () => {
  atPhone();
  items = [];
  linked([farQuestion, { ...farReply, at: now - 30 * min }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which disk/ }));
  type(box("Grug"), "The new one.");
  fireEvent.click(inFull().getByRole("button", { name: "Send" }));
  await waitFor(() => expect(acts()).toHaveLength(2));
  await waitFor(() => expect(fullItem()).toBeNull());
  fireEvent.click(page.getByRole("button", { name: /^The backup is done/ }));
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  await waitFor(() => expect(acts()).toEqual([
    post(`${grugAgent}/messages`, { sessionId: "durable-main", clientSendId: anId, message: "The new one." }),
    handledOnLab("q_1", farQuestion.at as number),
    handledOnLab("i-main", now - 30 * min),
  ]));
});

it.each([
  ["I typed", () => type(taskBox()!, "Sweep the shed.")],
  ["I added a file", () => choose(plan())],
])("keeps the agent of a new task when its link ends after %s", async (_name, startDraft) => {
  items = [];
  linked([]);
  const farIris = { id: "iris@attic", name: "Iris", durable: true, gateway: "attic" };
  agentList(farGrug, farIris);
  linkNames = ["homelab", "attic"];
  custom["GET /api/relay/gateways/attic/api/me/open-loops"] = () => Response.json({ items: [], questionCheck: false });
  custom[`POST ${grugAgent}/threads`] = () => Response.json({ error: "unknown_gateway" }, { status: 404 });
  const page = start();
  await page.findByText("No agent is waiting for you.");
  openTask();
  await waitFor(() => expect(picker("Grug")).toBeTruthy());
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:leaf"), revokeObjectURL: vi.fn() });
  custom["POST /api/media/upload?agentId=grug%40homelab"] = () => Response.json({ error: "unknown_gateway" }, { status: 404 });
  startDraft();
  linkNames = ["attic"];
  forgetGatewayList();
  listRead();
  // The activity event waits a moment before it reads.
  await new Promise((resolve) => setTimeout(resolve, 400));
  fireEvent.keyDown(taskBox()!, { key: "Enter" });
  await page.findByText(noAnswer);
  const sent = attached().length ? "/api/media/upload?agentId=grug%40homelab" : `${grugAgent}/threads`;
  expect(acts().map(({ url }) => url)).toEqual([sent]);
});

const day2 = 2 * day;
const closedItem = (id: string, over: object = {}, record: object = {}) => ({ id, type: "question", agent: orla,
  place: { kind: "main" }, text: `Closed ${id}?`, href: "/chat/orla", ...over,
  closed: { at: Date.now() - day2, by: "agent", reason: "No longer needed.", unanswered: false, ...record } });

/** This gateway with a list of closed items. `closed` is read at each list read. */
let shut: unknown[] | undefined;
function withClosed(handler?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  routes((url, init) => handler?.(url, init)
    ?? (url === "/api/me/open-loops" ? Response.json({ items, closed: shut, questionCheck }) : undefined));
}
const closedRow = (page: ReturnType<typeof start>) => page.findByRole("button", { name: /^Closed by agents/ });

it("counts what agents closed in a last row, closed at each visit, with the number without my answer", async () => {
  shut = [closedItem("a", {}, { unanswered: true }), closedItem("b", {}, { unanswered: true }), closedItem("c")];
  withClosed();
  const page = start();
  const group = await closedRow(page);
  expect(group.textContent).toBe("Closed by agents32 without your answer");
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(page.queryByText("Closed a?")).toBeNull();
  expect(within(root.querySelector<HTMLElement>(".open-loops-column")!).getAllByRole("button").at(-1)).toBe(group);
});

it("shows only the count when each closed item had my answer", async () => {
  shut = [closedItem("c")];
  withClosed();
  expect((await closedRow(start())).textContent).toBe("Closed by agents1");
});

it.each([["an empty list", []], ["no list", undefined]])("has no row for %s of closed items", async (_name, list) => {
  shut = list;
  withClosed();
  const page = start();
  await page.findByRole("region", { name: "New replies 2" });
  expect(page.queryByRole("button", { name: /^Closed by agents/ })).toBeNull();
});

const openClosed = async (page: ReturnType<typeof start>) => fireEvent.click(await closedRow(page));
const closedTexts = () => [...root.querySelectorAll(".open-loops-closed li")]
  .map((item) => [...item.querySelectorAll("p")].map((line) => line.textContent));
const reopenButton = (text: string) => within(root).getByRole("button", { name: `Reopen: ${text}` }) as HTMLButtonElement;

it("says who closed each item, when and why, and keeps J, K and E off these items", async () => {
  items = [main];
  shut = [
    closedItem("a", { text: "Which box?" }, { unanswered: true, reason: "The order went out.", at: Date.now() - 3 * 60 * min }),
    closedItem("b", { agent: bram, text: "Order the twine", type: "loop" }, { by: "keeper", reason: undefined }),
    closedItem("c", { text: "Nursery", type: "thread" }, { at: Date.now(), reason: "Done." }),
  ];
  withClosed();
  const page = start();
  await openClosed(page);
  // Newest close first.
  expect(closedTexts()).toEqual([
    ["Nursery", "Closed by Orla just now", "Done."],
    ["Which box?", "Closed by Orla 3 hours ago, without your answer", "The order went out."],
    ["Order the twine", "Closed by Bram’s memory keeper 2 days ago"],
  ]);
  expect(reopenButton("Which box?").textContent).toBe("Reopen");

  page.getByRole("button", { name: /^Closed by agents/ }).focus();
  const row = page.getByRole("button", { name: /^Twelve crates/ });
  press("j");
  expect(document.activeElement).toBe(row);
  press("j");
  expect(document.activeElement).toBe(row);
  press("k");
  expect(document.activeElement).toBe(row);
  reopenButton("Which box?").focus();
  press("e");
  expect(writes).toEqual([]);
});

it("is closed again at the next visit", async () => {
  shut = [closedItem("a")];
  withClosed();
  const page = start();
  await openClosed(page);
  const rail = within(page.getByRole("navigation", { name: "Primary" }));
  fireEvent.click(rail.getByRole("link", { name: "Agents" }));
  await waitFor(() => expect(page.queryByRole("button", { name: /^Closed by agents/ })).toBeNull());
  fireEvent.click(rail.getByRole("link", { name: "Open loops" }));
  expect((await closedRow(page)).getAttribute("aria-expanded")).toBe("false");
});

const farClosed = (over: object = {}, record: object = {}) => fromLab(closedItem("q_9@homelab",
  { agent: grug, text: "Which fan?", href: "/chat/grug%40homelab", ...over }, record));

it("merges the closed items of all gateways, newest first, and drops those of a gateway that does not answer", async () => {
  items = [];
  shut = [closedItem("a", {}, { at: Date.now() - 2 * day }), closedItem("b", {}, { at: Date.now() - 4 * day })];
  linked([]);
  const before = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === "/api/me/open-loops") return Response.json({ items, closed: shut, questionCheck: true });
    if (url === `${lab}/api/me/open-loops` && far.status === 200) {
      return Response.json({ items: [], closed: [farClosed({}, { at: Date.now() - 3 * day })], questionCheck: false });
    }
    return before(input, init);
  });
  const page = start();
  await openClosed(page);
  await waitFor(() => expect(closedTexts().map(([text]) => text)).toEqual(["Closed a?", "Which fan?", "Closed b?"]));
  far.status = 502;
  listRead();
  await waitFor(() => expect(closedTexts().map(([text]) => text)).toEqual(["Closed a?", "Closed b?"]));
});

it("keeps the focus on a Reopen button when a new list arrives", async () => {
  shut = [closedItem("a")];
  withClosed();
  const page = start();
  await openClosed(page);
  reopenButton("Closed a?").focus();
  shut = [closedItem("a"), closedItem("b", {}, { at: Date.now() - day })];
  listRead();
  await waitFor(() => expect(closedTexts()).toHaveLength(2));
  expect(document.activeElement).toBe(reopenButton("Closed a?"));
});

const handledPut = (id: string, path = "") =>
  ({ method: "PUT", url: `${path}/api/me/open-loops/handled`, body: { id, at: 0, handled: false } });

it.each([
  ["a question", "question", { kind: "main" }],
  ["a posted item", "loop", { kind: "none" }],
  ["a memory loop", "loop", { kind: "memory", opens: "chat" }],
])("reopens %s with the handled call", async (_name, type, place) => {
  shut = [closedItem("a", { type, place })];
  requests = [];
  withClosed((url, init) => {
    if (init?.method && init.method !== "GET") requests.push({ method: init.method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return undefined;
  });
  const page = start();
  await openClosed(page);
  fireEvent.click(reopenButton("Closed a?"));
  await waitFor(() => expect(changes()).toEqual([handledPut("a")]));
});

it("reopens a private thread with its reopen route", async () => {
  shut = [closedItem("i-t", { type: "thread", text: "Nursery", place: { kind: "thread", thread: { id: "th_9", title: "Nursery" } } })];
  requests = [];
  withClosed((url, init) => {
    if (init?.method === "POST") {
      requests.push({ method: "POST", url });
      return Response.json({});
    }
    return undefined;
  });
  const page = start();
  await openClosed(page);
  fireEvent.click(reopenButton("Nursery"));
  await waitFor(() => expect(changes()).toEqual([{ method: "POST", url: "/api/agents/orla/threads/th_9/reopen" }]));
});

/** A linked gateway with closed items. */
function linkedClosed(closed: unknown[]) {
  items = [];
  linked([]);
  const before = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => String(input) === `${lab}/api/me/open-loops`
    ? Response.json({ items: far.items, closed, questionCheck: false }) : before(input, init));
}

it("reopens a linked item on its gateway with the raw ID, and a linked thread with the linked agent ID", async () => {
  linkedClosed([farClosed(), farClosed({ type: "thread", id: "i-t@homelab", text: "Old logs",
    place: { kind: "thread", thread: { id: "th_3", title: "Old logs" } } })]);
  custom[`POST ${grugAgent}/threads/th_3/reopen`] = () => Response.json({});
  const page = start();
  await openClosed(page);
  fireEvent.click(await waitFor(() => reopenButton("Which fan?")));
  await waitFor(() => expect(acts()).toEqual([handledPut("q_9", lab)]));
  fireEvent.click(reopenButton("Old logs"));
  await waitFor(() => expect(acts().at(-1)).toEqual(post(`${grugAgent}/threads/th_3/reopen`, {})));
});

/** A gateway where a reopen takes the item out of the closed list and puts `back` in the open list. */
function reopening(back: unknown[], handler?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  requests = [];
  withClosed((url, init) => {
    const custom = handler?.(url, init);
    if (custom) return custom;
    const method = init?.method ?? "GET";
    if (method === "GET" || url.endsWith("/read") || url === "/api/me/agent-read") return undefined;
    requests.push({ method, url });
    if (url !== "/api/me/open-loops/handled" && !url.endsWith("/reopen")) return undefined;
    shut = (shut as { id: string }[]).slice(1);
    items = [...items, ...back];
    return Response.json({});
  });
}
async function reopenClosed(page: ReturnType<typeof start>, text: string) {
  await openClosed(page);
  const button = reopenButton(text);
  button.focus();
  fireEvent.click(button);
}
const nursery = { kind: "thread", thread: { id: "th_9", title: "Nursery" } };
const closedThread = closedItem("i-t", { type: "thread", text: "Nursery", place: nursery });
const expanded = (name: RegExp) => waitFor(() =>
  expect(within(root).getByRole("button", { name, expanded: true })).toBeTruthy());
const opened = (id: string) => waitFor(() => expect(box().closest("li")!.dataset.id).toBe(id));

it("opens the reopened question in its section, with the focus in its reply box, and says Reopened", async () => {
  items = [ask(1)];
  shut = [closedItem("q_2", { text: "Question 2?" })];
  reopening([ask(2)]);
  const page = start();
  await reopenClosed(page, "Question 2?");
  await opened("q_2");
  expect(document.activeElement).toBe(box());
  expect(box().closest("section")!.getAttribute("aria-labelledby")).toBe("open-loops-waiting");
  expect(page.queryByRole("button", { name: /^Closed by agents/ })).toBeNull();
  await waitFor(() => expect(status(page).textContent).toBe("Reopened"));
  expect(root.querySelector(".open-loops-message")).toBeNull();
});

const memoryClosed = { id: "m_1", type: "loop", agent: orla, place: { kind: "memory", opens: "chat" }, text: "Pallet order",
  href: "/chat/orla", closed: { at: now - day, by: "agent", unanswered: false } };
const threadClosed = { ...memoryClosed, id: "i-t", type: "thread", place: nursery, text: "Nursery", href: "/chat/orla?thread=th_9" };
const postedClosed = { ...memoryClosed, id: "q_p", type: "question", place: { kind: "none" }, text: "Gate?", href: "/open-loops" };
it.each([
  ["a memory loop", memoryClosed, { type: "loop", status: "quiet" }, "Reopened in Orla’s memory", "Open memory", "/chat/orla?panel=memory"],
  ["a quiet thread", threadClosed, { type: "thread", status: "quiet" }, "Thread reopened", "Open thread", "/chat/orla?thread=th_9"],
  ["a posted item without a chat", postedClosed, { type: "loop", status: "quiet" }, "Reopened. It does not wait for you", "Open chat", "/open-loops"],
  ["a posted item of a room", { ...postedClosed, place: { kind: "room", room: { id: "orchard", name: "Orchard" } }, href: "/rooms/orchard" },
    { type: "loop", status: "quiet" }, "Reopened. It does not wait for you", "Open room", "/rooms/orchard"],
  ["a posted item of a thread", { ...postedClosed, place: nursery, href: "/chat/orla?thread=th_9" },
    { type: "loop", status: "quiet" }, "Reopened. It does not wait for you", "Open thread", "/chat/orla?thread=th_9"],
])("says where %s is after a reopen, with a link", async (_name, closed, listed, text, label, href) => {
  items = [main];
  shut = [closed];
  reopening([{ ...closed, at: now - day, ...listed }]);
  const page = start();
  await reopenClosed(page, closed.text);
  const link = await page.findByRole("link", { name: label });
  expect(link.getAttribute("href")).toBe(href);
  expect(link.closest(".open-loops-message")!.textContent).toBe(text + label);
  await waitFor(() => expect(status(page).textContent).toBe(text));
  expect(page.queryByRole("button", { name: new RegExp("^" + closed.text.slice(0, 5)) })).toBeNull();
});

it("opens the row of a reopened thread before a question of the same thread", async () => {
  items = [];
  shut = [closedThread];
  reopening([{ ...ask(1), place: nursery },
    { id: "i-t", type: "reply", status: "new", agent: orla, place: nursery, text: "Seeds ordered.", at: now - min, href: "/chat/orla?thread=th_9" }]);
  const page = start();
  await reopenClosed(page, "Nursery");
  await expanded(/Seeds ordered\.|Nursery/);
  expect(box().closest("section")!.getAttribute("aria-labelledby")).toBe("open-loops-replies");
});

it.each([["question", "question"], ["posted loop", "loop"]])(
  "opens the %s that stands for a reopened thread", async (_name, type) => {
    items = [];
    shut = [closedThread];
    // A memory loop and a question of another agent with the same thread ID do not stand for it.
    reopening([{ ...ask(3), agent: bram, place: nursery }, { ...ask(1), type, place: nursery }]);
    const page = start();
    await reopenClosed(page, "Nursery");
    await waitFor(() => expect(box().closest("li")!.dataset.id).toBe("q_1"));
    expect(document.activeElement).toBe(box());
  });

it.each([
  ["the next Reopen button", ["a", "b"], () => reopenButton("Closed b?")],
  ["the group row", ["b", "a"], () => within(root).getByRole("button", { name: /^Closed by agents/ })],
  ["the row above", ["a"], () => within(root).getByRole("button", { name: /^Twelve crates/ })],
])("opens nothing when the list has no such item, and moves the focus to %s", async (_name, ids, target) => {
  items = [main];
  shut = ids.map((id, index) => closedItem(id, {}, { at: now - (index + 1) * day }));
  requests = [];
  // The item with the ID "a" is reopened.
  withClosed((url, init) => {
    if (init?.method !== "PUT" || !url.endsWith("/handled")) return undefined;
    shut = (shut as { id: string }[]).filter((item) => item.id !== "a");
    return Response.json({ ok: true });
  });
  const page = start();
  await reopenClosed(page, "Closed a?");
  await waitFor(() => expect(document.activeElement).toBe(target()));
  expect(root.querySelector('[aria-expanded="true"].open-loops-row')).toBeNull();
  await waitFor(() => expect(status(page).textContent).toBe("Reopened. It does not wait for you"));
});

it("tells two items with the same text apart for the focus", async () => {
  shut = [closedItem("a", { text: "Same?" }, { at: now - day }), closedItem("b", { text: "Same?" }, { at: now - 2 * day })];
  withClosed((url, init) => {
    if (init?.method !== "PUT" || !url.endsWith("/handled")) return undefined;
    shut = (shut as { id: string }[]).filter((item) => item.id !== "b");
    return Response.json({ ok: true });
  });
  const page = start();
  await openClosed(page);
  const last = page.getAllByRole("button", { name: "Reopen: Same?" })[1]!;
  last.focus();
  fireEvent.click(last);
  await waitFor(() => expect(document.activeElement).toBe(page.getByRole("button", { name: /^Closed by agents/ })));
});

it("opens nothing when the read after a reopen fails, and takes the item out of the row", async () => {
  shut = [closedItem("a"), closedItem("b")];
  let broken = false;
  reopening([], (url, init) => {
    if (init?.method === "PUT" && url.endsWith("/handled")) broken = true;
    return broken && url === "/api/me/open-loops" ? Response.json({ error: "no" }, { status: 500 }) : undefined;
  });
  const page = start();
  await reopenClosed(page, "Closed a?");
  await waitFor(() => expect(document.activeElement).toBe(reopenButton("Closed b?")));
  expect(page.queryByRole("button", { name: "Reopen: Closed a?" })).toBeNull();
  expect(status(page).textContent).toBe("Reopened");
});

it("does not take a list read that started before the reopen ended", async () => {
  items = [main];
  shut = [closedItem("q_2", { text: "Question 2?" })];
  let release: (() => void) | undefined;
  let hold = false;
  reopening([ask(2)], (url) => {
    if (url !== "/api/me/open-loops" || !hold) return undefined;
    hold = false;
    // The held answer says what the gateway had when the read came.
    const old = Response.json({ items, closed: shut, questionCheck: true });
    return new Promise<Response>((resolve) => { release = () => resolve(old); });
  });
  const page = start();
  await openClosed(page);
  hold = true;
  listRead();
  await waitFor(() => expect(release).toBeTruthy());
  fireEvent.click(reopenButton("Question 2?"));
  await waitFor(() => expect(requests).toHaveLength(1));
  release!();
  await opened("q_2");
});

it("opens a reopened item full screen at phone width", async () => {
  atPhone();
  items = [main];
  shut = [closedThread];
  reopening([{ id: "i-t", type: "reply", status: "new", agent: orla, place: nursery, text: "Nursery", at: now - day, href: "/chat/orla?thread=th_9" }]);
  const page = start();
  await reopenClosed(page, "Nursery");
  await waitFor(() => expect(page.getByRole("dialog", { name: "Nursery" })).toBeTruthy());
  expect(document.activeElement).toBe(back());
  await waitFor(() => expect(inFull().getByRole("status").textContent).toBe("Reopened"));
  fireEvent.click(back());
  expect(document.activeElement).toBe(page.getByRole("button", { name: /^Nursery/ }));
});

it("keeps the item of a failed reopen, says why, and sends no second request while the call runs", async () => {
  shut = [closedItem("a")];
  let release!: (response: Response) => void;
  reopening([], (url, init) => {
    if (init?.method !== "PUT" || !url.endsWith("/handled")) return undefined;
    requests.push({ method: "PUT", url });
    return new Promise<Response>((resolve) => { release = resolve; });
  });
  const page = start();
  await reopenClosed(page, "Closed a?");
  fireEvent.click(reopenButton("Closed a?"));
  expect(requests).toHaveLength(1);
  release(Response.json({ error: "The agent is offline." }, { status: 503 }));
  await waitFor(() => expect(page.getByRole("alert").textContent).toBe("Couldn’t reopen. The agent is offline."));
  expect(reopenButton("Closed a?")).toBeTruthy();
  fireEvent.click(reopenButton("Closed a?"));
  expect(requests).toHaveLength(2);
});

it.each([["posted item", { kind: "none" }], ["memory loop", { kind: "memory", opens: "chat" }]])(
  "reopens a linked %s on its gateway with the raw ID", async (_name, place) => {
    linkedClosed([farClosed({ type: "loop", place })]);
    const page = start();
    await openClosed(page);
    fireEvent.click(await waitFor(() => reopenButton("Which fan?")));
    await waitFor(() => expect(acts()).toEqual([handledPut("q_9", lab)]));
  });

it("says that a linked gateway did not answer a reopen", async () => {
  linkedClosed([farClosed()]);
  custom[`PUT ${lab}/api/me/open-loops/handled`] = () => Response.json({ error: "gateway_offline" }, { status: 502 });
  const page = start();
  await openClosed(page);
  fireEvent.click(await waitFor(() => reopenButton("Which fan?")));
  await waitFor(() => expect(page.getByRole("alert").textContent).toBe("Couldn’t reopen. The gateway “homelab” did not answer."));
});

it("turns Reopen off in an impersonated session", async () => {
  multiUser = true;
  impersonating = true;
  shut = [closedItem("a")];
  withClosed();
  const page = start();
  await openClosed(page);
  await waitFor(() => expect(reopenButton("Closed a?").disabled).toBe(true));
});

it("drops the closed items of a gateway whose link ended", async () => {
  shut = [closedItem("a")];
  linkedClosed([farClosed()]);
  const before = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => String(input) === "/api/me/open-loops"
    ? Response.json({ items: [], closed: shut, questionCheck: true }) : before(input, init));
  const page = start();
  await openClosed(page);
  await waitFor(() => expect(closedTexts()).toHaveLength(2));
  linkNames = [];
  forgetGatewayList();
  listRead();
  await waitFor(() => expect(closedTexts().map(([text]) => text)).toEqual(["Closed a?"]));
});

const picture = () => new File(["leaf"], "leaf.png", { type: "image/png" });
const plan = () => new File(["Plan"], "plan.txt", { type: "text/plain" });
/** The answer of the upload route: the file under its name in the inbound directory. */
const uploaded = (init?: RequestInit) => {
  const file = (init!.body as FormData).get("file") as File;
  return Response.json({ path: `/inbound/${file.name}`, filename: file.name, mimeType: file.type, size: file.size });
};
const stored = (name: string, mimeType: string, size = 4) => ({ path: `/inbound/${name}`, mimeType, filename: name, size });

/** A gateway with agents that also takes uploads. `answer` can replace the answer of an upload or of a thread. */
function filing(answer: (url: string) => Response | undefined = () => undefined) {
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:leaf"), revokeObjectURL: vi.fn() });
  dispatching();
  const before = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (!url.startsWith("/api/media/upload")) {
      const sent = await before(input, init);
      return (init?.method === "POST" && url.endsWith("/threads") && answer(url)) || sent;
    }
    requests.push({ method: "POST", url });
    return answer(url) ?? uploaded(init);
  });
}

const form = () => within(root.querySelector<HTMLElement>(".open-loops-new")!);
const choose = (...files: File[]) => fireEvent.change(form().getByLabelText("Choose attachments"), { target: { files } });
const attached = () => [...root.querySelectorAll(".open-loops-new .attachment-name")].map((name) => name.textContent);
const sendButton = () => form().getByRole("button", { name: "Send" }) as HTMLButtonElement;

async function openFiling(answer?: Parameters<typeof filing>[0]) {
  items = [main];
  filing(answer);
  const page = start();
  await page.findByRole("button", { name: /^Twelve crates/ });
  press("n");
  await waitFor(() => expect(picker("Bram")).toBeTruthy());
  return page;
}

it("shows picked files, removes one, and starts a task with files only", async () => {
  await openFiling();
  expect(sendButton().disabled).toBe(true);
  const clicked = vi.spyOn(form().getByLabelText("Choose attachments") as HTMLInputElement, "click");
  fireEvent.click(form().getByRole("button", { name: "Attach files" }));
  expect(clicked).toHaveBeenCalled();
  choose(picture(), plan());
  expect(attached()).toEqual(["leaf.png", "plan.txt"]);
  expect(root.querySelector(".open-loops-new img.attachment-thumb")!.getAttribute("src")).toBe("blob:leaf");
  fireEvent.click(form().getByRole("button", { name: "Remove plan.txt" }));
  expect(attached()).toEqual(["leaf.png"]);
  expect(sendButton().disabled).toBe(false);
  fireEvent.click(sendButton());
  await waitFor(() => expect(taskBox()).toBeNull());
  expect(changes()).toEqual([
    { method: "POST", url: "/api/media/upload?agentId=bram" },
    { method: "POST", url: "/api/agents/bram/threads",
      body: { message: "Attached file(s).", clientSendId: anyId, attachments: [stored("leaf.png", "image/png")] } },
  ]);
  press("n");
  expect(attached()).toEqual([]);
});

const dragged = (...files: File[]) => ({ dataTransfer: { types: ["Files"], files } });
const dropText = "Drop files into the new task.";

const replyDrop = "Drop files into the reply.";
/** The one drop line of the page, and the form that it is above. */
const dropLine = () => {
  const lines = [...root.querySelectorAll(".drop-banner")].map((line) =>
    `${line.textContent} ${line.closest(".open-loops-new") ? "(New task)" : "(row)"}`);
  return lines.join(", ");
};

it("gives a drop to the form under the pointer, and elsewhere to the one open form or to New task", async () => {
  items = [main, roomReply];
  filing();
  const page = start();
  const row = await page.findByRole("button", { name: /^Twelve crates/ });
  const elsewhere = page.getByRole("heading", { name: "Open loops" });
  // No form is open.
  fireEvent.dragEnter(row, dragged(plan()));
  expect(dropLine()).toBe("");
  fireEvent.dragLeave(row, dragged(plan()));

  fireEvent.click(row);
  fireEvent.dragEnter(elsewhere, dragged(plan()));
  expect(dropLine()).toBe(`${replyDrop} (row)`);
  fireEvent.drop(elsewhere, dragged(plan()));
  expect(dropLine()).toBe("");
  expect(filesOf()).toEqual(["plan.txt"]);

  fireEvent.click(newTaskButton());
  await waitFor(() => expect(taskBox()).toBeTruthy());
  // On the message of the open row, then on New task, then elsewhere.
  const message = row.closest("li")!.querySelector(".open-loops-links")!;
  fireEvent.dragEnter(message, dragged(picture()));
  expect(dropLine()).toBe(`${replyDrop} (row)`);
  fireEvent.dragEnter(taskBox()!, dragged(picture()));
  fireEvent.dragLeave(message, dragged(picture()));
  expect(dropLine()).toBe(`${dropText} (New task)`);
  fireEvent.dragEnter(elsewhere, dragged(picture()));
  fireEvent.dragLeave(taskBox()!, dragged(picture()));
  expect(dropLine()).toBe(`${dropText} (New task)`);
  fireEvent.dragOver(row, dragged(picture()));
  expect(dropLine()).toBe(`${replyDrop} (row)`);
  fireEvent.dragLeave(elsewhere, dragged(picture()));
  expect(dropLine()).toBe("");

  fireEvent.drop(message, dragged(picture()));
  expect([filesOf(), attached()]).toEqual([["plan.txt", "leaf.png"], []]);
  fireEvent.drop(elsewhere, dragged(picture()));
  fireEvent.drop(taskBox()!, dragged(plan()));
  expect([filesOf(), attached()]).toEqual([["plan.txt", "leaf.png"], ["leaf.png", "plan.txt"]]);
});

it("adds nothing on a drop on a row that sends", async () => {
  items = [main, roomReply];
  const { release, route } = heldSend();
  closing([], route);
  uploading();
  const page = start();
  const row = await page.findByRole("button", { name: /^Twelve crates/ });
  fireEvent.click(row);
  addFiles("Orla", picture());
  const form = box().closest("form")!;
  press("Enter");
  fireEvent.dragEnter(form, dragged(plan()));
  expect(dropLine()).toBe("");
  fireEvent.drop(form, dragged(plan()));
  expect([...form.querySelectorAll(".attachment-name")].map((name) => name.textContent)).toEqual(["leaf.png"]);
  release();
  await gone(page, /Twelve crates/);
});

it("takes a drop also after a failed first load", async () => {
  items = [main];
  listStatus = 500;
  filing();
  const page = start();
  const again = await page.findByRole("button", { name: "Try again" });
  listStatus = 200;
  fireEvent.click(again);
  await page.findByRole("button", { name: /^Twelve crates/ });
  press("n");
  await waitFor(() => expect(taskBox()).toBeTruthy());
  fireEvent.drop(taskBox()!, dragged(plan()));
  expect(attached()).toEqual(["plan.txt"]);
});

it("adds nothing on a drop in an impersonated session", async () => {
  items = [main];
  multiUser = true;
  impersonating = true;
  filing();
  const page = start();
  const row = await page.findByRole("button", { name: /^Twelve crates/ });
  await waitFor(() => expect(newTaskButton().disabled).toBe(true));
  press("n");
  expect(taskBox()).toBeNull();
  fireEvent.dragEnter(row, dragged(plan()));
  expect(page.queryByText(dropText)).toBeNull();
  fireEvent.drop(row, dragged(plan()));
  fireEvent.click(row);
  expect((replyForm().getByRole("button", { name: "Attach files" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.dragEnter(box(), dragged(plan()));
  expect(dropLine()).toBe("");
  fireEvent.drop(box(), dragged(plan()));
  expect(root.querySelector(".attachment-pill")).toBeNull();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("/api/media/upload"))).toBe(false);
});

const uploads = () => requests.filter(({ url }) => url.startsWith("/api/media/upload"));
const threadSends = () => threadPosts().map(({ body }) => body as { message: string; clientSendId: string; attachments?: unknown });

it("keeps the text and the files after a failed upload or send, and retries with the same send ID until the files change", async () => {
  let fail: "upload" | "thread" | undefined = "upload";
  const page = await openFiling((url) => fail && url.includes(fail === "upload" ? "/media/upload" : "/threads")
    ? Response.json({ error: `The ${fail} failed.` }, { status: 500 }) : undefined);
  type(taskBox()!, "Count these.");
  choose(plan());
  press("Enter");
  await page.findByText("The upload failed.");
  expect(threadSends()).toEqual([]);
  expect([taskBox()!.value, attached()]).toEqual(["Count these.", ["plan.txt"]]);

  fail = "thread";
  fireEvent.click(sendButton());
  await page.findByText("The thread failed.");
  fireEvent.click(page.getByRole("button", { name: "Cancel" }));
  fireEvent.click(newTaskButton());
  press("Escape");
  fireEvent.click(newTaskButton());
  expect([taskBox()!.value, attached()]).toEqual(["Count these.", ["plan.txt"]]);
  fireEvent.click(sendButton());
  await waitFor(() => expect(threadSends()).toHaveLength(2));
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  expect(threadSends()[1]!.clientSendId).toBe(threadSends()[0]!.clientSendId);

  choose(picture());
  fireEvent.click(sendButton());
  await waitFor(() => expect(threadSends()).toHaveLength(3));
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  expect(threadSends()[2]!.clientSendId).not.toBe(threadSends()[0]!.clientSendId);

  fail = undefined;
  fireEvent.click(sendButton());
  await waitFor(() => expect(taskBox()).toBeNull());
  expect(threadSends()[3]).toEqual({ message: "Count these.", clientSendId: threadSends()[2]!.clientSendId,
    attachments: [stored("plan.txt", "text/plain"), stored("leaf.png", "image/png")] });
});

it("locks the files while a task goes out, and takes no file for a stop command", async () => {
  items = [main];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  filing();
  const before = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).startsWith("/api/media/upload")) await held;
    return before(input, init);
  });
  const page = start();
  await page.findByRole("button", { name: /^Twelve crates/ });
  press("n");
  await waitFor(() => expect(picker("Bram")).toBeTruthy());
  type(taskBox()!, "/stop");
  choose(plan());
  press("Enter");
  await page.findByText("Use this command in the chat.");
  expect(uploads()).toEqual([]);

  type(taskBox()!, "");
  fireEvent.click(sendButton());
  await page.findByText("Uploading…");
  expect((form().getByRole("button", { name: "Attach files" }) as HTMLButtonElement).disabled).toBe(true);
  expect((form().getByRole("button", { name: "Remove plan.txt" }) as HTMLButtonElement).disabled).toBe(true);
  expect(taskBox()!.readOnly).toBe(true);
  fireEvent.drop(taskBox()!, dragged(picture()));
  expect(page.getByText("Wait for the current upload to finish before attaching files.")).toBeTruthy();
  expect(attached()).toEqual(["plan.txt"]);
  release();
  await waitFor(() => expect(taskBox()).toBeNull());
  expect(threadSends()).toHaveLength(1);
  fireEvent.click(newTaskButton());
  expect(form().queryByRole("alert")).toBeNull();
});

it("shows the error texts of the chat for a wrong type and a file above 25 MB", async () => {
  const page = await openFiling();
  choose(new File(["x"], "tool.exe", { type: "application/x-msdownload" }));
  expect(page.getByRole("alert").textContent).toBe("Unsupported file type: tool.exe");
  const large = new File(["x"], "large.txt", { type: "text/plain" });
  Object.defineProperty(large, "size", { value: 26 * 1024 * 1024 });
  fireEvent.drop(taskBox()!, dragged(large));
  expect(page.getByRole("alert").textContent).toBe("large.txt is too large (26.0 MB). The limit is 25 MB.");
  expect(attached()).toEqual([]);
});

it("starts a task with files with a linked agent on its gateway, and names a gateway that does not answer", async () => {
  items = [];
  linked([]);
  agentList(myOrla, farGrug);
  let away = true;
  const before = vi.mocked(fetch).getMockImplementation()!;
  const urls: string[] = [];
  const sent: unknown[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith("/api/media/upload")) {
      urls.push(url);
      return away ? Response.json({ error: "gateway_offline" }, { status: 502 }) : uploaded(init);
    }
    if (init?.method === "POST" && url.endsWith("/threads")) {
      urls.push(url);
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ id: "th_new" }, { status: 201 });
    }
    return before(input, init);
  });
  const page = start();
  await page.findByText("No agent is waiting for you.");
  openTask();
  await choices("Orla");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Grug" }));
  choose(plan());
  fireEvent.click(sendButton());
  await page.findByText("The gateway “homelab” did not answer.");
  away = false;
  fireEvent.click(sendButton());
  await waitFor(() => expect(sent).toEqual([
    { message: "Attached file(s).", clientSendId: anId, attachments: [stored("plan.txt", "text/plain")] },
  ]));
  const upload = "/api/media/upload?agentId=grug%40homelab";
  expect(urls).toEqual([upload, upload, `${grugAgent}/threads`]);
});

/** Takes uploads to the gateway and to a room, on top of the routes of the test. `answer` can replace one. */
function uploading(answer: (url: string, file: File) => Response | Promise<Response> | undefined = () => undefined) {
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:leaf"), revokeObjectURL: vi.fn() });
  const before = vi.mocked(fetch).getMockImplementation()!;
  const urls: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    const room = init?.method === "POST" && /\/rooms\/[^/]+\/files$/.test(url);
    if (!url.startsWith("/api/media/upload") && !room) return before(input, init);
    // A test with a linked gateway records its calls elsewhere.
    urls.push(url);
    requests?.push({ method: "POST", url });
    const file = (init!.body as FormData).get("file") as File;
    return await answer(url, file)
      ?? (room ? Response.json({ id: "f_" + file.name }, { status: 201 }) : uploaded(init));
  });
  return urls;
}
const replyForm = (name = "Orla") => within(box(name).closest("form")!);
const addFiles = (name: string, ...files: File[]) =>
  fireEvent.change(replyForm(name).getByLabelText("Choose attachments"), { target: { files } });
const filesOf = (name = "Orla") =>
  [...box(name).closest("form")!.querySelectorAll(".attachment-name")].map((file) => file.textContent);
const replySend = (name = "Orla") => replyForm(name).getByRole("button", { name: "Send" }) as HTMLButtonElement;

it("adds files to a reply with the button, removes one, and sends files only in one message", async () => {
  items = [main, roomReply];
  closing();
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  expect(replySend().disabled).toBe(true);
  const clicked = vi.spyOn(replyForm().getByLabelText("Choose attachments") as HTMLInputElement, "click");
  fireEvent.click(replyForm().getByRole("button", { name: "Attach files" }));
  expect(clicked).toHaveBeenCalled();
  addFiles("Orla", picture(), plan());
  expect(filesOf()).toEqual(["leaf.png", "plan.txt"]);
  expect(box().closest("form")!.querySelector("img.attachment-thumb")!.getAttribute("src")).toBe("blob:leaf");
  fireEvent.click(replyForm().getByRole("button", { name: "Remove plan.txt" }));
  expect(filesOf()).toEqual(["leaf.png"]);
  expect(replySend().disabled).toBe(false);
  fireEvent.click(replySend());
  await gone(page, /Twelve crates/);
  expect(changes()).toEqual([
    { method: "POST", url: "/api/media/upload?agentId=orla" },
    { method: "POST", url: "/api/agents/orla/messages", body: { sessionId: "durable-main", clientSendId: anyId,
      message: "Attached file(s).", attachments: [stored("leaf.png", "image/png")] } },
    handledBody(main, true),
  ]);
});

const photo = stored("leaf.png", "image/png");
const upload = "/api/media/upload?agentId=orla";
it.each([
  ["Main", ask(1), "/api/agents/orla/messages",
    { sessionId: "durable-main", message: "Yes.", clientSendId: anyId, attachments: [photo] }],
  ["a private thread", inThread(1), "/api/agents/orla/messages",
    { sessionId: "thread:th_9", message: "Yes.", clientSendId: anyId, attachments: [photo] }],
  ["a posted item without a chat", posted, "/api/agents/orla/threads",
    { message: expect.stringMatching(/^Yes\.\n\n> /), clientSendId: anyId, attachments: [photo] }],
  ["a memory loop", loop("m"), "/api/agents/orla/messages",
    { sessionId: "durable-main", message: expect.stringMatching(/^Yes\.\n\n> \*\*Question:\*\*/), clientSendId: anyId,
      attachments: [photo] }],
])("sends the text and a file of a reply to %s in one message", async (_name, item, url, body) => {
  atMonday();
  items = [item];
  exchanges = { ...note, ...gateContext };
  closing();
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: new RegExp("^" + item.text.slice(0, 8)) }));
  addFiles("Orla", picture());
  type(box(), "Yes.");
  press("Enter");
  await waitFor(() => expect(changes().slice(0, 2)).toEqual([{ method: "POST", url: upload }, { method: "POST", url, body }]));
});

it("sends the files once more to a closed private thread that it reopens, with one upload", async () => {
  atMonday();
  items = [inThread(1)];
  let closed = true;
  closing([], (url) => {
    if (url.endsWith("/reopen")) closed = false;
    return url.endsWith("/messages") && closed ? Response.json({ error: "Thread is closed" }, { status: 409 }) : undefined;
  });
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  addFiles("Orla", picture());
  press("Enter");
  await gone(page, /Question 1\?/);
  expect(changes().map(({ url }) => url)).toEqual([upload, "/api/agents/orla/messages",
    "/api/agents/orla/threads/th_9/reopen", "/api/agents/orla/messages", "/api/me/open-loops/handled"]);
  expect(sent()[1]).toEqual({ url: "/api/agents/orla/messages", sessionId: "thread:th_9",
    message: "Attached file(s).", clientSendId: sendId(0), attachments: [photo] });
});

const inRoom = { ...ask(1), place: { kind: "room", room: { id: "orchard", name: "Orchard" } } };
it.each([
  ["a room", inRoom, "/api/rooms/orchard", "Yes.", "@orla Yes."],
  ["a room thread", inRoomThread(1), "/api/rooms/orchard/threads/th_1", "Yes.", "@orla Yes."],
  ["a room thread, files only", inRoomThread(1), "/api/rooms/orchard/threads/th_1", "", "@orla Attached file(s)."],
])("puts the files of a reply in %s into the room files and on the message", async (_name, item, path, text, message) => {
  atMonday();
  items = [item];
  closing();
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  addFiles("Orla", picture(), plan());
  type(box(), text);
  press("Enter");
  await waitFor(() => expect(changes().slice(0, 3)).toEqual([
    { method: "POST", url: "/api/rooms/orchard/files" },
    { method: "POST", url: "/api/rooms/orchard/files" },
    { method: "POST", url: path + "/messages", body: { clientSendId: anyId, message,
      attachments: [{ fileId: "f_leaf.png" }, { fileId: "f_plan.txt" }] } },
  ]));
});

it("retries a room reply without a second copy of a file that is in the room already", async () => {
  items = [roomReply];
  let fail: "upload" | "message" | undefined = "upload";
  closing([], (url) => url.endsWith("/messages") && fail === "message" ? refused() : undefined);
  const names: string[] = [];
  uploading((_url, file) => {
    names.push(file.name);
    return fail === "upload" && file.name === "plan.txt" ? Response.json({ error: "no" }, { status: 500 }) : undefined;
  });
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Use the large crates/ }));
  addFiles("Bram", picture(), plan());
  press("Enter");
  await page.findByText("Could not upload plan.txt.");
  expect(posts()).toEqual([]);
  expect(filesOf("Bram")).toEqual(["leaf.png", "plan.txt"]);
  fail = "message";
  fireEvent.click(replySend("Bram"));
  await page.findByText("The agent is offline.");
  await leavePage(page);
  visitAgain(page);
  await waitFor(() => expect(filesOf("Bram")).toEqual(["leaf.png", "plan.txt"]));
  fail = undefined;
  fireEvent.click(replySend("Bram"));
  await gone(page, /Use the large crates/);
  expect(names).toEqual(["leaf.png", "plan.txt", "plan.txt"]);
  expect(posts()).toHaveLength(2);
  expect(sendId(1)).toBe(sendId(0));
});

it.each([["a Main item", ask(1)], ["a room item", inRoomThread(1)]])(
  "starts the thread of another agent with the files of a reply to %s, uploaded for that agent", async (_name, item) => {
    atMonday();
    items = [item];
    dispatching();
    uploading();
    const page = start();
    fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
    const from = item.place.kind === "main" ? "Orla" : "Orla in #Orchard";
    await waitFor(() => expect(picker(from).hasAttribute("disabled")).toBe(false));
    addFiles("Orla", picture());
    pickAgent(from, "Bram");
    expect(filesOf("Bram")).toEqual(["leaf.png"]);
    expect(replyForm("Bram").getByRole("button", { name: "Attach files" })).toBeTruthy();
    fireEvent.click(replySend("Bram"));
    await waitFor(() => expect(changes().slice(0, 2)).toEqual([
      { method: "POST", url: "/api/media/upload?agentId=bram" },
      { method: "POST", url: "/api/agents/bram/threads", body: {
        message: expect.stringMatching(/^Attached file\(s\)\.\n\n> /), clientSendId: anyId, attachments: [photo] } },
    ]));
  });

it("uploads the files of a redirect to the linked gateway of the new agent, and starts the thread there", async () => {
  items = [localQuestion];
  linked([]);
  agentList(myOrla, farGrug);
  const uploads = uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which crate/ }));
  addFiles("Orla", picture());
  await choices("Orla");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Grug" }));
  fireEvent.click(replySend("Grug"));
  await waitFor(() => expect(acts()[0]).toEqual(post(`${grugAgent}/threads`, { clientSendId: anId,
    message: expect.stringMatching(/^Attached file\(s\)\.\n\n> /), attachments: [photo] })));
  expect(uploads).toEqual(["/api/media/upload?agentId=grug%40homelab"]);
});

it.each([
  ["private chat", farQuestion, [`/api/media/upload?agentId=grug%40homelab`, `${grugAgent}/messages`],
    { sessionId: "durable-main", message: "Attached file(s).", attachments: [photo] }],
  ["room", farRoom, [`${lab}/api/rooms/shed/files`, `${lab}/api/rooms/shed/threads/th_9/messages`],
    { message: "@grug Attached file(s).", attachments: [{ fileId: "f_leaf.png" }] }],
])("sends the upload and the message of a linked %s item to its gateway", async (_name, item, urls, body) => {
  items = [];
  linked([item]);
  const uploads = uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which/ }));
  addFiles("Grug", picture());
  press("Enter");
  const message = () => acts().find(({ url }) => url.endsWith("/messages"));
  await waitFor(() => expect(message()).toEqual(post(urls[1]!, { ...body, clientSendId: anId })));
  expect(uploads).toEqual([urls[0]]);
});

it("keeps files with their row: a row with files only stays, and each reply takes its own", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  closing();
  uploading();
  const page = start();
  const first = await page.findByRole("button", { name: /^Question 1\?/ });
  fireEvent.click(first);
  addFiles("Orla", picture());
  fireEvent.click(page.getByRole("button", { name: /^Question 2\?/ }));
  expect(filesOf()).toEqual([]);
  addFiles("Orla", plan());

  // The server drops the first question. Its files are unsent, so the row stays.
  items = [ask(2)];
  await nextRead();
  fireEvent.click(page.getByRole("button", { name: /^Question 1\?/ }));
  expect(filesOf()).toEqual(["leaf.png"]);
  fireEvent.click(page.getByRole("button", { name: /^Question 2\?/ }));
  expect(filesOf()).toEqual(["plan.txt"]);
  press("Enter");
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect((posts()[0]!.body as { attachments: unknown }).attachments).toEqual([stored("plan.txt", "text/plain")]);
});

it("sends files to the agent that the row had when the first file came in", async () => {
  items = [roomReply];
  closing();
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Use the large crates/ }));
  addFiles("Bram", picture());
  items = [{ ...roomReply, agent: orla, text: "Orla answers now." }];
  await nextRead();
  addFiles("Bram", plan());
  type(box("Bram"), "Here.");
  press("Enter");
  await waitFor(() => expect(posts().map(({ body }) => (body as { message: string }).message))
    .toEqual(["@bram Here."]));
});

it.each([["upload", /media\/upload/, "The upload failed."], ["send", /\/messages$/, "The agent is offline."]])(
  "keeps text and files after a failed %s, also after a page change, and retries with the same send ID",
  async (step, _url, reason) => {
    items = [main];
    let fail = true;
    closing([], (url) => step === "send" && fail && url.endsWith("/messages") ? refused() : undefined);
    uploading(() => step === "upload" && fail ? Response.json({ error: reason }, { status: 500 }) : undefined);
    const page = start();
    fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
    addFiles("Orla", picture());
    type(box(), "Count these.");
    press("Enter");
    await page.findByText(reason);
    expect([box().value, filesOf()]).toEqual(["Count these.", ["leaf.png"]]);

    await leavePage(page);
    visitAgain(page);
    await waitFor(() => expect([box().value, filesOf()]).toEqual(["Count these.", ["leaf.png"]]));
    expect(page.getByText(reason)).toBeTruthy();
    expect(box().closest("form")!.querySelector("img.attachment-thumb")!.getAttribute("src")).toBe("blob:leaf");
    expect(vi.mocked(URL.revokeObjectURL)).not.toHaveBeenCalled();
    fail = false;
    fireEvent.click(replySend());
    await gone(page, /Twelve crates/);
    if (step === "send") expect(sendId(1)).toBe(sendId(0));
    expect((posts().at(-1)!.body as { attachments: unknown }).attachments).toEqual([photo]);
  });

it("gives a retry with another file list a new send ID, also a retry of files only", async () => {
  items = [main];
  let fail = true;
  closing([], (url) => fail && url.endsWith("/messages") ? refused() : undefined);
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  addFiles("Orla", plan());
  press("Enter");
  await page.findByText("The agent is offline.");
  await leavePage(page);
  visitAgain(page);
  await waitFor(() => expect(filesOf()).toEqual(["plan.txt"]));
  fireEvent.click(replySend());
  await waitFor(() => expect(posts()).toHaveLength(2));
  await waitFor(() => expect(replySend().disabled).toBe(false));
  addFiles("Orla", picture());
  fail = false;
  fireEvent.click(replySend());
  await gone(page, /Twelve crates/);
  expect(sendId(1)).toBe(sendId(0));
  expect(sendId(2)).not.toBe(sendId(0));
});

it("drops the failed files of a link that ended while the page was away, and releases their previews", async () => {
  items = [main];
  linked([farQuestion]);
  custom[`POST ${grugAgent}/messages`] = refused;
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which disk/ }));
  addFiles("Grug", picture());
  press("Enter");
  await page.findByText("The agent is offline.");
  await leavePage(page);
  linkNames = [];
  forgetGatewayList();
  visitAgain(page);
  await page.findByRole("button", { name: /^Twelve crates/ });
  await gone(page, /Which disk/);
  expect(root.querySelector(".attachment-pill")).toBeNull();
  await waitFor(() => expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:leaf"]]));
});

it("keeps the failed files of a linked item when the read of the links fails after a page change", async () => {
  items = [main];
  linked([farQuestion]);
  custom[`POST ${grugAgent}/messages`] = refused;
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which disk/ }));
  addFiles("Grug", picture());
  press("Enter");
  await page.findByText("The agent is offline.");
  await leavePage(page);
  custom["GET /api/relay/gateways"] = () => Response.json({}, { status: 500 });
  forgetGatewayList();
  visitAgain(page);
  await page.findByRole("button", { name: /^Twelve crates/ });
  await later(100);
  expect(filesOf("Grug")).toEqual(["leaf.png"]);
  expect(vi.mocked(URL.revokeObjectURL)).not.toHaveBeenCalled();
});

it("locks the files of a sent row with no upload label, and releases them after the send", async () => {
  items = [main];
  const { release, route } = heldSend();
  closing([], route);
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  addFiles("Orla", picture());
  press("Enter");
  press("Enter");
  expect(filesOf()).toEqual(["leaf.png"]);
  expect((replyForm().getByRole("button", { name: "Remove leaf.png" }) as HTMLButtonElement).disabled).toBe(true);
  expect((replyForm().getByRole("button", { name: "Attach files" }) as HTMLButtonElement).disabled).toBe(true);
  expect(page.queryByText("Uploading…")).toBeNull();
  // The word shows and the row leaves, while the send still runs.
  expect(vi.mocked(URL.revokeObjectURL)).not.toHaveBeenCalled();
  await gone(page, /Twelve crates/);
  release();
  await waitFor(() => expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:leaf"]]));
});

it.each([["a page change", "leave"], ["a close", "close"]])("releases unsent files after %s", async (_name, how) => {
  items = [main];
  closing();
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  addFiles("Orla", picture());
  expect(vi.mocked(URL.revokeObjectURL)).not.toHaveBeenCalled();
  if (how === "leave") await leavePage(page);
  else {
    fireEvent.click(page.getByRole("button", { name: "Mark handled: Twelve crates." }));
    // The gateway closed the item and the draft is gone: the row keeps its pills while it says its word.
    await waitFor(() => expect(root.querySelector(".open-loops-word")).toBeTruthy());
    expect(filesOf()).toEqual(["leaf.png"]);
    expect(vi.mocked(URL.revokeObjectURL)).not.toHaveBeenCalled();
    await gone(page, /Twelve crates/);
  }
  await waitFor(() => expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:leaf"]]));
});

it("keeps a failed draft that gets another file during a close that started before a page change", async () => {
  items = [main];
  let release!: () => void;
  const held = new Promise<Response>((resolve) => { release = () => resolve(Response.json({ ok: true })); });
  closing([], (url) => url.endsWith("/messages") ? refused() : url.endsWith("/handled") ? held : undefined);
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  addFiles("Orla", plan());
  press("Enter");
  await page.findByText("The agent is offline.");
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Twelve crates." }));
  await leavePage(page);
  visitAgain(page);
  await waitFor(() => expect(filesOf()).toEqual(["plan.txt"]));
  addFiles("Orla", picture());
  release();
  await later(1000);
  expect(filesOf()).toEqual(["plan.txt", "leaf.png"]);
  expect(vi.mocked(URL.revokeObjectURL)).not.toHaveBeenCalled();
});

const tooLarge = () => {
  const file = new File(["x"], "large.txt", { type: "text/plain" });
  Object.defineProperty(file, "size", { value: 26 * 1024 * 1024 });
  return file;
};

it("shows the error texts of the chat for a file that a reply does not take", async () => {
  items = [main];
  closing();
  uploading();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  addFiles("Orla", new File(["x"], "tool.exe", { type: "application/x-msdownload" }));
  expect(page.getByRole("alert").textContent).toBe("Unsupported file type: tool.exe");
  addFiles("Orla", tooLarge());
  expect(page.getByRole("alert").textContent).toBe("large.txt is too large (26.0 MB). The limit is 25 MB.");
  expect(filesOf()).toEqual([]);
  expect(replySend().disabled).toBe(true);
});

it("takes files in the full-screen item of a phone, also from a drop, with New task open behind it", async () => {
  atPhone();
  items = [main];
  closing();
  uploading();
  const page = start();
  const row = await page.findByRole("button", { name: /^Twelve crates/ });
  press("n");
  await waitFor(() => expect(taskBox()).toBeTruthy());
  fireEvent.click(row);
  expect((inFull().getByRole("button", { name: "Attach files" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.dragEnter(fullItem()!, dragged(plan()));
  expect(dropLine()).toBe(`${replyDrop} (row)`);
  fireEvent.drop(fullItem()!, dragged(plan()));
  addFiles("Orla", picture());
  expect([filesOf(), attached()]).toEqual([["plan.txt", "leaf.png"], []]);
  fireEvent.click(replySend());
  await waitFor(() => expect(posts().map(({ body }) => (body as { attachments: unknown }).attachments))
    .toEqual([[stored("plan.txt", "text/plain"), stored("leaf.png", "image/png")]]));
});

// Last: the setting that it turns off stays cached for the tests after it.
const itemOf = (page: ReturnType<typeof start>, name: RegExp) => page.getByRole("button", { name }).closest("li")!;
/** The word of a row that leaves, at the right of the row. */
const rowText = (page: ReturnType<typeof start>, name: RegExp) => page.getByRole("button", { name }).textContent;

it("shows Sent in the row at once, and the row leaves while the send still runs", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  const { route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  expect(rowText(page, /^Orla.*Sent/)).toBe("OrlaMainSent");
  expect(itemOf(page, /^Orla.*Sent/).querySelector(".done")).toBeTruthy();
  expect(box().readOnly).toBe(true);
  await gone(page, /Question 1\?|Sent/);
  focusedClosed(row(page, /^Question 2\?/));
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
});

/** The focus of the window reads the list at once: the read ends during the word. */
const readNow = () => window.dispatchEvent(new Event("focus"));
const couldNot = "Couldn’t send to Orla. The agent is offline.";
const waitingRows = (page: ReturnType<typeof start>) => rows(page.getByRole("region", { name: /Waiting for you/ }));

it("brings a row that left back in its place when its send fails, and leaves the open row alone", async () => {
  atMonday();
  items = [ask(1), ask(2), ask(3)];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  await gone(page, /Question 1\?|Sent/);
  fireEvent.click(page.getByRole("button", { name: /^Question 2\?/ }));
  const other = box();
  type(other, "Later.");
  release(refused());
  expect((await page.findByRole("alert")).textContent).toBe(couldNot);
  // Row 2 is open: its box and links are in the section too.
  expect(waitingRows(page).filter((text) => /^(Question|OrlaMain)/.test(text!)))
    .toEqual(["Question 1?OrlaNot sent", expect.stringMatching(/^OrlaMain/), "Question 3?Orla17 d"]);
  expect(document.activeElement).toBe(other);
  expect(other.value).toBe("Later.");
  expect(changes()).toHaveLength(1);
  fireEvent.click(page.getByRole("button", { name: /^Question 1\?/ }));
  expect(box().value).toBe("Yes.");
  expect(page.getAllByRole("alert").map((alert) => alert.textContent)).toContain(couldNot);
});

it("opens the row again after a failed send, when the row left and no other row is open", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  await gone(page, /Question 1\?|Sent/);
  release(refused());
  await waitFor(() => expect(box().value).toBe("Yes."));
  // In the message, and above the box of the row that opened again.
  expect(page.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([couldNot, couldNot]);
  expect(within(box().closest("li")!).getByText("Question 1?")).toBeTruthy();
});

it("leaves a focus in New task where it is when the open row leaves", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  closing();
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  fireEvent.click(newTaskButton());
  const task = taskBox()!;
  task.focus();
  await gone(page, /Question 1\?|Sent/);
  expect(document.activeElement).toBe(task);
});

it("moves with J and K, opens with Enter and closes with E from the row that has the focus after a reply", async () => {
  atMonday();
  items = [ask(1), ask(2), ask(3)];
  closing();
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  await gone(page, /Question 1\?/);
  focusedClosed(row(page, /^Question 2\?/));
  press("j");
  focusedClosed(row(page, /^Question 3\?/));
  press("k");
  focusedClosed(row(page, /^Question 2\?/));
  // Enter on a button is its click.
  fireEvent.click(document.activeElement!);
  expect(document.activeElement).toBe(box());
  press("Escape");
  press("e");
  await gone(page, /Question 2\?/);
  expect(changes().at(-1)).toEqual(handledBody(ask(2), true));
});

it("gives the focus to Show more when the full-screen row and the next one are both below it", async () => {
  atPhone();
  atMonday();
  items = Array.from({ length: 12 }, (_, n) => ask(n + 1));
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 10\?/ }));
  fireEvent.click(step("Next"));
  type(box(), "Yes.");
  box().focus();
  press("Enter");
  await waitFor(() => expect(fullItem()).toBeNull());
  expect(document.activeElement).toBe(page.getByRole("button", { name: /^Show \d+ more/ }));
});

it("stays on the phone list when a send fails late, and keeps the text and the reason in the row", async () => {
  atPhone();
  atMonday();
  items = [ask(1), ask(2)];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  type(box(), "Yes.");
  box().focus();
  press("Enter");
  await gone(page, /Question 1\?|Sent/);
  release(refused());
  expect((await page.findByRole("alert")).textContent).toBe(couldNot);
  expect(fullItem()).toBeNull();
  expect(rowText(page, /^Question 1\?/)).toBe("Question 1?OrlaNot sentUnread");
  fireEvent.click(row(page, /^Question 1\?/));
  expect(box().value).toBe("Yes.");
  expect(inFull().getAllByRole("alert").map((alert) => alert.textContent)).toContain(couldNot);
});

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("stops the word when a send fails at once, and keeps the open row with its text to change", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  closing([], (url) => url.endsWith("/messages") ? refused() : undefined);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  expect((await page.findByRole("alert")).textContent).toBe(couldNot);
  await later(700);
  expect(rowText(page, /^OrlaMain/)).toBe("OrlaMain19 d");
  expect(itemOf(page, /^OrlaMain/).querySelector(".done")).toBeNull();
  expect(box().value).toBe("Yes.");
  expect(box().readOnly).toBe(false);
  // Nothing but the reason above the box.
  expect(page.getAllByRole("alert")).toHaveLength(1);
});

it("says that a send failed, and keeps the row closed, when the user opened another row during the word", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  fireEvent.click(page.getByRole("button", { name: /^Question 2\?/ }));
  release(refused());
  expect((await page.findByRole("alert")).textContent).toBe(couldNot);
  await later(700);
  expect(rowText(page, /^Question 1\?/)).toBe("Question 1?OrlaNot sentUnread");
  expect(page.getByRole("button", { name: /^Question 1\?/ }).getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(box());
  expect(box().value).toBe("");
});

const leavePage = async (page: ReturnType<typeof start>) => {
  fireEvent.click(within(page.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "Chats" }));
  await waitFor(() => expect(root.querySelector(".open-loops")).toBeNull());
};
const visitAgain = (page: ReturnType<typeof start>) =>
  fireEvent.click(within(page.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "Open loops" }));

it("keeps a sent item away after the user left and returned, while the send still runs", async () => {
  items = [main, roomReply];
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Twelve crates/, "Good.");
  await leavePage(page);
  await later(700);
  visitAgain(page);
  await page.findByRole("button", { name: /^Use the large crates/ });
  await nextRead();
  expect(page.queryByRole("button", { name: /Twelve crates/ })).toBeNull();
  release();
  await waitFor(() => expect(changes().at(-1)).toEqual(handledBody(main, true)));
  await nextRead();
  expect(page.queryByRole("button", { name: /Twelve crates/ })).toBeNull();
});

it("says that a send failed after the user left the page, and has the row and its text at the next visit", async () => {
  items = [main, roomReply];
  const { release, route } = heldSend();
  let fail = true;
  closing([], (url) => fail ? route(url) : undefined);
  const page = start();
  await answer(page, /^Twelve crates/, "Good.");
  await leavePage(page);
  release(refused());
  expect((await page.findByRole("alert")).textContent).toContain("Couldn’t send to Orla. Try again in Open loops.");
  visitAgain(page);
  // No other row is open, so the failed one opens. The focus stays where the user put it.
  await waitFor(() => expect(box().value).toBe("Good."));
  expect(page.getByText("The agent is offline.")).toBeTruthy();
  expect(document.activeElement).not.toBe(box());
  fail = false;
  box().focus();
  press("Enter");
  await gone(page, /Twelve crates/);
  expect(posts()).toHaveLength(2);
  expect(sendId(1)).toBe(sendId(0));
});

it("lets all other unsent text go with the page", async () => {
  items = [main, roomReply];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  type(box(), "Not yet.");
  await leavePage(page);
  visitAgain(page);
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  expect(box().value).toBe("");
});

const memoryLoop = { id: "m_w", type: "loop", status: "waiting", agent: orla, place: { kind: "memory", opens: "chat" },
  text: "Which soil?", at: now - 3 * day, href: "/chat/orla" };
const threadOpen = [{ id: "th_9", closed: false, generation: 1 }];

it.each([
  ["an item that is only marked", main, /^Mark handled: /, "Handled"],
  ["a thread", thread, /^Close thread: Seeds/, "Closed"],
  ["a memory loop", memoryLoop, /^Close loop: /, "Closed"],
])("shows the word of the close of %s in the row, then takes the row away", async (_name, item, circle, word) => {
  items = [item, roomReply];
  closing(threadOpen);
  const page = start();
  const button = await page.findByRole("button", { name: circle });
  const entry = button.closest("li")!;
  fireEvent.click(button);
  await waitFor(() => expect(entry.textContent).toContain(word));
  expect(entry.querySelector(".done")).toBeTruthy();
  await waitFor(() => expect(entry.isConnected).toBe(false));
  fireEvent.click(await page.findByRole("button", { name: "Undo" }));
  const back = await page.findByRole("button", { name: circle });
  expect(back.closest("li")!.textContent).not.toContain(word);
  expect(back.closest("li")!.querySelector(".done")).toBeNull();
});

it("shows the word on each row of a closed thread, also when the list drops the others first", async () => {
  atMonday();
  items = [inThread(1), inThread(2), main];
  closing(threadOpen);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Close thread: Question 1?" }));
  await waitFor(() => expect(rowText(page, /^Question 1\?/)).toBe("Question 1?OrlaNurseryClosed"));
  readNow();
  await later(50);
  expect(rowText(page, /^Question 2\?/)).toBe("Question 2?OrlaNurseryClosed");
  const closed = [/^Question 1\?/, /^Question 2\?/].map((name) => itemOf(page, name));
  expect(closed.map((entry) => !!entry.querySelector(".done .open-loops-circle"))).toEqual([true, true]);
  // They leave together: when one is gone, both are gone.
  await waitFor(() => expect(closed.every((entry) => entry.isConnected)).toBe(false), { interval: 10 });
  expect(closed.map((entry) => entry.isConnected)).toEqual([false, false]);
});

it("starts a close in a thread after the send that runs there, and not when that send failed", async () => {
  atMonday();
  items = [inThread(1), inThread(2)];
  let send = heldSend();
  closing(threadOpen, (url) => send.route(url));
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  await gone(page, /Question 1\?/);
  const circle = page.getByRole("button", { name: "Close thread: Question 2?" });
  const closes = () => changes().filter(({ url }) => url.endsWith("/close"));
  fireEvent.click(circle);
  await later(600);
  expect(circle.closest("li")!.querySelector(".done")).toBeTruthy();
  expect(closes()).toEqual([]);
  send.release(refused());
  // The row of the failed send opens again, so the reason shows twice.
  await page.findAllByRole("alert");
  await later(600);
  expect(closes()).toEqual([]);
  expect(page.getByRole("button", { name: "Close thread: Question 2?" }).closest("li")!.querySelector(".done")).toBeNull();
  // The same again, with a send that the gateway takes.
  send = heldSend();
  fireEvent.click(page.getByRole("button", { name: "Close thread: Question 1?" }).closest("li")!
    .querySelector(".open-loops-row")!);
  await answer(page, /^Question 1\?/, "Yes.");
  await gone(page, /Question 1\?/);
  fireEvent.click(page.getByRole("button", { name: "Close thread: Question 2?" }));
  send.release();
  await waitFor(() => expect(closes()).toHaveLength(1));
  await gone(page, /Question 2\?/);
});

it.each([
  ["a question that left the list", ask(1), /^Question 1\?/, []],
  ["a waiting memory loop that is quiet now", memoryLoop, /^Which soil/, [{ ...memoryLoop, status: "quiet" }]],
])("keeps the row of %s over a list read during the word", async (_name, item, name, listed) => {
  atMonday();
  items = [item, ask(2)];
  const { route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, name, "Loam.");
  items = [...listed, ask(2)];
  readNow();
  await later(50);
  expect(rows(page.getByRole("region", { name: /Waiting for you 2/ })).some((text) => text!.endsWith("Sent"))).toBe(true);
  expect(page.queryByRole("button", { name: /Still open/ })).toBeNull();
});

it("says in the full-screen item that the reply is sent, then shows the list", async () => {
  atPhone();
  atMonday();
  items = [ask(1), ask(2)];
  const { route } = heldSend();
  closing([], route);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  type(box(), "Yes.");
  box().focus();
  press("Enter");
  expect(inFull().getByRole("button", { name: "Sent" })).toBeTruthy();
  expect(inFull().queryByRole("button", { name: "Mark handled" })).toBeNull();
  await gone(page, /Question 1\?/);
  expect(fullItem()).toBeNull();
});

it("shows the word with reduced motion too", async () => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} })
    .mockImplementation((query: string) => ({ matches: query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
  items = [main, roomReply];
  closing();
  const page = start();
  const button = await page.findByRole("button", { name: "Mark handled: Twelve crates." });
  const entry = button.closest("li")!;
  fireEvent.click(button);
  await waitFor(() => expect(entry.textContent).toContain("Handled"));
  await later(200);
  expect(entry.isConnected).toBe(true);
});

it("shows a failed row below the tenth question at the next visit", async () => {
  atMonday();
  items = Array.from({ length: 12 }, (_, n) => ask(n + 1));
  const { release, route } = heldSend();
  closing([], route);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Show 2 more" }));
  await answer(page, /^Question 11\?/, "Yes.");
  await leavePage(page);
  release(refused());
  atPhone();
  visitAgain(page);
  expect((await page.findByRole("button", { name: /^Question 11\?/ })).textContent).toBe("Question 11?OrlaNot sentUnread");
});

it("keeps the place of a waiting loop without a date, when the list reorders it during the word", async () => {
  const undated = (id: string, text: string, status = "waiting") => ({ ...memoryLoop, id, text, at: undefined, status });
  items = [undated("m_1", "Which soil?"), undated("m_2", "Which pot?")];
  const { route } = heldSend();
  closing([], route);
  const page = start();
  await answer(page, /^Which soil/, "Loam.");
  items = [undated("m_2", "Which pot?"), undated("m_1", "Which soil?", "quiet")];
  readNow();
  await later(50);
  const section = page.getByRole("region", { name: /Waiting for you 2/ });
  expect(rows(section).filter((text) => text!.startsWith("Which")).map((text) => text!.slice(0, 9)))
    .toEqual(["Which soi", "Which pot"]);
});

it("shows Sent at once for a redirect to another agent", async () => {
  items = [main, roomReply];
  let release!: () => void;
  const held = new Promise<Response>((resolve) => { release = () => resolve(Response.json({ id: "th_new" }, { status: 201 })); });
  exchanges["i-main"] = exchange("Twelve crates.", main.at);
  dispatching(() => held);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  await waitFor(() => { fireEvent.click(picker()); within(root).getByRole("menuitemradio", { name: "Bram" }); });
  fireEvent.click(page.getByRole("menuitemradio", { name: "Bram" }));
  type(box("Bram"), "Keep them dry.");
  press("Enter");
  expect(rowText(page, /^OrlaMain/)).toBe("OrlaMainSent");
  await confirmsAndLeaves(page);
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Bram"));
  release();
});

it("shows Sent at once for an item of a linked gateway", async () => {
  items = [main];
  linked([farQuestion]);
  const send = held();
  custom[`POST ${grugAgent}/messages`] = send.answer;
  const page = start();
  await answer(page, /^Which disk/, "The new one.", "Grug");
  expect(rowText(page, /^GrugMain/)).toBe("GrugMainSent");
  await confirmsAndLeaves(page);
  send.release(Response.json({ status: "accepted" }));
});

it("says that a send failed when the link ended, and brings no row back", async () => {
  items = [main];
  linked([farQuestion]);
  const send = held();
  custom[`POST ${grugAgent}/messages`] = send.answer;
  const page = start();
  await answer(page, /^Which disk/, "The new one.", "Grug");
  await gone(page, /GrugMain|Which disk/);
  unlink();
  await later(100);
  send.release(refused());
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t send to Grug. The agent is offline.");
  expect(page.queryByRole("button", { name: /Which disk/ })).toBeNull();
});

it("does not bring a closed item back with its failed text, when the user leaves during the word", async () => {
  items = [main, roomReply];
  let fail = true;
  closing([], (url) => url.endsWith("/messages") && fail ? refused() : undefined);
  const page = start();
  await answer(page, /^Twelve crates/, "Good.");
  await page.findByRole("alert");
  fail = false;
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Twelve crates." }));
  await waitFor(() => expect(page.getByText("Handled")).toBeTruthy());
  await leavePage(page);
  visitAgain(page);
  await page.findByRole("button", { name: /^Use the large crates/ });
  await nextRead();
  expect(page.queryByRole("button", { name: /Twelve crates/ })).toBeNull();
});

it("locks the box of an open row while its close confirms, and keeps the text in it", async () => {
  items = [main, roomReply];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  type(box(), "Not yet.");
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Twelve crates." }));
  await waitFor(() => expect(page.getByText("Handled")).toBeTruthy());
  expect(box().readOnly).toBe(true);
  expect(box().value).toBe("Not yet.");
});

it.each([["skips the collapse with reduced motion", true, 0], ["takes the row away also when the collapse never ends", false, 1]])(
  "%s", async (_name, reduced, animations) => {
    window.matchMedia = vi.fn().mockImplementation((query: string) =>
      ({ matches: reduced && query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    // jsdom has no animation: this one never ends, as in a hidden window.
    const animate = vi.fn(() => ({ cancel() {}, finished: new Promise(() => {}) }));
    Element.prototype.animate = animate as unknown as Element["animate"];
    try {
      items = [main, roomReply];
      closing();
      const page = start();
      const button = await page.findByRole("button", { name: "Mark handled: Twelve crates." });
      const entry = button.closest("li")!;
      fireEvent.click(button);
      await waitFor(() => expect(entry.isConnected).toBe(false), { timeout: 2000 });
      expect(animate).toHaveBeenCalledTimes(animations);
    } finally {
      delete (Element.prototype as Partial<Element>).animate;
    }
  });

it.each([["", "a new text"], ["One more thing.", "the same text again"]])(
  "keeps the text that I typed at a new visit, when a slow close from before ends: %s%s", async (before) => {
  items = [main, roomReply];
  let release!: () => void;
  const held = new Promise<Response>((resolve) => { release = () => resolve(Response.json({ ok: true })); });
  closing([], (url) => url.endsWith("/handled") ? held : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  if (before) type(box(), before);
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Twelve crates." }));
  await leavePage(page);
  visitAgain(page);
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  type(box(), "One more thing.");
  release();
  await later(50);
  expect(box().value).toBe("One more thing.");
});

/** The full check and "Sent" at once. The row stays for a moment, and then leaves with no answer of the gateway. */
async function confirmsAndLeaves(page: ReturnType<typeof start>) {
  const entry = page.getByText("Sent").closest("li")!;
  expect(entry.querySelector(".done .open-loops-circle")).toBeTruthy();
  await later(150);
  expect(entry.isConnected).toBe(true);
  await waitFor(() => expect(entry.isConnected).toBe(false), { timeout: 1500 });
}
const room = { kind: "room", room: { id: "orchard", name: "Orchard" } };
it.each([
  ["a private thread", inThread(1), "/api/agents/orla/messages"],
  ["a room", { ...ask(1), place: room }, "/api/rooms/orchard/messages"],
  ["a room thread", inRoomThread(1), "/api/rooms/orchard/threads/th_1/messages"],
  ["a posted item that starts a new thread", { ...ask(1), type: "loop", status: "waiting", key: "crates", place: { kind: "none" } },
    "/api/agents/orla/threads"],
])("shows Sent at once for %s, and takes the row away before the gateway answers", async (_name, item, path) => {
  atMonday();
  items = [item, ask(2)];
  const held = new Promise<Response>(() => {});
  closing([], (url) => url === path && requests.at(-1)?.url === url ? held : undefined);
  const page = start();
  await answer(page, /^Question 1\?/, "Yes.");
  await confirmsAndLeaves(page);
  focusedClosed(row(page, /^Question 2\?/));
  // The open question is marked read, and the reply goes out.
  expect(requests.map(({ url }) => url).sort()).toEqual(["/api/me/open-loops/read", path].sort());
});

it("holds Sent for 400 ms, then takes 250 ms to collapse the row", async () => {
  items = [ask(1), ask(2)];
  const { route } = heldSend();
  closing([], route);
  Element.prototype.animate = (() => ({ cancel() {} })) as unknown as Element["animate"];
  try {
    const page = start();
    fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
    type(box(), "Yes.");
    vi.useFakeTimers();
    press("Enter");
    const entry = page.getByText("Sent").closest("li")!;
    await vi.advanceTimersByTimeAsync(600);
    expect(entry.isConnected).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(entry.isConnected).toBe(false);
  } finally {
    delete (Element.prototype as Partial<Element>).animate;
  }
});

it("shows Sent at once for a redirect to an agent of a linked gateway", async () => {
  items = [localQuestion];
  linked([farQuestion]);
  agentList(myOrla, farGrug);
  const send = held();
  custom[`POST ${grugAgent}/threads`] = send.answer;
  const page = start();
  await page.findByRole("region", { name: "Waiting for you 2" });
  fireEvent.click(page.getByRole("button", { name: /^Which crate/ }));
  type(box(), "Take this.");
  await choices("Orla");
  fireEvent.click(within(root).getByRole("menuitemradio", { name: "Grug" }));
  type(box("Grug"), "Take this.");
  press("Enter");
  await confirmsAndLeaves(page);
  // The next row of the section takes the focus, and does not open.
  focusedClosed(row(page, /^Which disk/));
});

it("shows the list after the reply to the last item in the full-screen item", async () => {
  atPhone();
  items = [main];
  const { route } = heldSend();
  closing([], route);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  type(box(), "Good.");
  box().focus();
  press("Enter");
  expect(inFull().getByRole("button", { name: "Sent" })).toBeTruthy();
  await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
  expect(page.queryByRole("button", { name: /^Twelve crates/ })).toBeNull();
});

it("keeps a row and its place over a list read during the collapse", async () => {
  atMonday();
  items = [ask(1), ask(2)];
  const { route } = heldSend();
  closing([], route);
  const animate = vi.fn(() => ({ cancel() {} }));
  Element.prototype.animate = animate as unknown as Element["animate"];
  try {
    const page = start();
    await answer(page, /^Question 1\?/, "Yes.");
    const entry = page.getByText("Sent").closest("li")!;
    await waitFor(() => expect(animate).toHaveBeenCalled(), { interval: 10 });
    items = [ask(2)];
    readNow();
    await later(40);
    expect(entry.isConnected).toBe(true);
    expect(entry.parentElement!.firstElementChild).toBe(entry);
    expect(entry.textContent).toContain("Sent");
    await waitFor(() => expect(entry.isConnected).toBe(false));
  } finally {
    delete (Element.prototype as Partial<Element>).animate;
  }
});

it("keeps an open reply row whose thread turns quiet, and lets it go when I close it", async () => {
  items = [roomReply];
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Use the large crates/ });
  fireEvent.click(row);
  items = [{ ...roomReply, type: "thread", status: "quiet", text: "Crate sizes" }];
  listRead();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(page.getByRole("region", { name: "New replies 1" })).toBeTruthy();
  fireEvent.click(row);
  await waitFor(() => expect(page.queryByRole("region", { name: /New replies/ })).toBeNull());
  expect(page.queryByText("Crate sizes")).toBeNull();
});

it("can retry the failed text of a loop that another person closed, also after a page change", async () => {
  items = [loop("m", { status: "waiting", text: "Which pallet do we use?" })];
  exchanges = { m: { reply: { text: "Two sizes came." } } };
  let gone = false;
  let fail = true;
  closing([], (url) => url.endsWith("/messages") && fail ? refused()
    : gone && url.includes("/exchange?") ? Response.json({}, { status: 404 }) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Which pallet/ }));
  await page.findByText("Two sizes came.");
  type(box(), "The blue one.");
  press("Enter");
  await page.findByText("The agent is offline.");
  await leavePage(page);
  gone = true;
  items = [];
  fail = false;
  visitAgain(page);
  const section = await page.findByRole("region", { name: "Waiting for you 1" });
  const row = within(section).getByRole("button", { name: /^Which pallet|^Orla/ });
  if (row.getAttribute("aria-expanded") === "false") fireEvent.click(row);
  await waitFor(() => expect(box().value).toBe("The blue one."));
  box().focus();
  press("Enter");
  await waitFor(() => expect(posts().length).toBe(2));
});

it("sends the unsent text of a loop that another person closed, with the note that I saw", async () => {
  items = [loop("m", { status: "waiting", text: "Which pallet do we use?" })];
  exchanges = { m: { reply: { text: "Two sizes came." } } };
  let gone = false;
  closing([], (url) => gone && url.includes("/exchange?") ? Response.json({}, { status: 404 }) : undefined);
  const page = start();
  const row = await page.findByRole("button", { name: /^Which pallet/ });
  fireEvent.click(row);
  await page.findByText("Two sizes came.");
  type(box(), "The blue one.");
  fireEvent.click(row);
  gone = true;
  items = [];
  window.dispatchEvent(new Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  fireEvent.click(within(page.getByRole("region", { name: "Waiting for you 1" })).getByRole("button", { name: /Which pallet/, expanded: false }));
  press("Enter");
  await waitFor(() => expect(changes().map(({ body }) => (body as { message?: string }).message)).toEqual([
    expect.stringMatching(/^The blue one\.\n\n[^]*> Two sizes came\./),
  ]));
});

it("keeps the unsent text of a loop that another person closed in Waiting for you, until it is cleared", async () => {
  items = [loop("m", { status: "waiting", text: "Which pallet do we use?" })];
  closing();
  const page = start();
  const row = await page.findByRole("button", { name: /^Which pallet/ });
  fireEvent.click(row);
  type(box(), "The blue one.");
  fireEvent.click(row);
  items = [];
  window.dispatchEvent(new Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const section = page.getByRole("region", { name: "Waiting for you 1" });
  fireEvent.click(within(section).getByRole("button", { name: /Which pallet/ , expanded: false }));
  expect(box().value).toBe("The blue one.");
  type(box(), "");
  fireEvent.click(within(section).getByRole("button", { name: /Which pallet/, expanded: true }));
  await waitFor(() => expect(page.queryByRole("region", { name: /Waiting for you/ })).toBeNull());
});

// Read and unread loops.
const asked = (n: number, read: boolean, more?: object) => ({ ...question(n, (20 - n) * day), read, ...more });
const readMarks = () => writes.filter((call) => call.url === "/api/me/open-loops/read").map((call) => call.body);
const marked = (n: number, read: boolean) => ({ id: "q_" + n, text: `Question ${n}?`, read });
const rail = (page: ReturnType<typeof start>) =>
  within(page.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: /^Open loops/ });

it("marks a loop as read when it opens, and the rail follows without a reload", async () => {
  atMonday();
  items = [asked(1, false)];
  waiting = true;
  routes((url) => {
    if (url === "/api/me/open-loops/read") waiting = false;
    return undefined;
  });
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1\?.*Unread$/ });
  await waitFor(() => expect(rail(page).getAttribute("aria-label")).toBe("Open loops, unread"));
  fireEvent.click(row);
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true)]));
  await waitFor(() => expect(rail(page).getAttribute("aria-label")).toBe("Open loops"));
  expect(row.textContent).not.toContain("Unread");
  expect(page.getByRole("region", { name: "Waiting for you 1" })).toBeTruthy();
});

it("marks a loop as read and unread with its dot, without opening it", async () => {
  atMonday();
  items = [asked(1, false)];
  routes();
  const page = start();
  const dot = await page.findByRole("button", { name: "Mark as read: Question 1?" });
  expect(dot.getAttribute("title")).toBe("Mark as read (U)");
  const row = page.getByRole("button", { name: /^Question 1\?/ });
  fireEvent.click(dot);
  expect(dot.getAttribute("aria-label")).toBe("Mark as unread: Question 1?");
  expect(row.textContent).not.toContain("Unread");
  expect(row.getAttribute("aria-expanded")).toBe("false");
  await waitFor(() => expect(status(page).textContent).toBe("Marked as read"));
  fireEvent.click(dot);
  await waitFor(() => expect(status(page).textContent).toBe("Marked as unread"));
  expect(row.textContent).toContain("Unread");
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true), marked(1, false)]));
});

it("puts the old state back when a mark fails, with a reason only after a click", async () => {
  atMonday();
  items = [asked(1, false)];
  let fails = true;
  let tries = 0;
  routes((url) => url === "/api/me/open-loops/read" && (tries++, fails)
    ? Response.json({ error: "Gateway is busy" }, { status: 500 }) : undefined);
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1\?/ });
  // Opening says nothing about a failed mark.
  fireEvent.click(row);
  await waitFor(() => expect(tries).toBe(1));
  await waitFor(() => expect(row.textContent).toContain("Unread"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(tries).toBe(1);
  expect(page.queryByRole("alert")).toBeNull();
  fireEvent.click(row);

  fireEvent.click(page.getByRole("button", { name: "Mark as read: Question 1?" }));
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t mark as read. Gateway is busy");
  expect(page.getByRole("button", { name: "Mark as read: Question 1?" })).toBeTruthy();

  // The next list read tries the mark of an open loop again.
  fireEvent.click(row);
  await waitFor(() => expect(tries).toBe(3));
  await waitFor(() => expect(row.textContent).toContain("Unread"));
  fails = false;
  listRead();
  await waitFor(() => expect(tries).toBe(4));
  expect(row.textContent).not.toContain("Unread");
});

it("does not bring the old read state back with a list read that started before the mark", async () => {
  atMonday();
  items = [asked(1, false)];
  let held: ((response: Response) => void) | undefined;
  let hold = false;
  routes((url) => url === "/api/me/open-loops" && hold ? new Promise<Response>((resolve) => { held = resolve; }) : undefined);
  const page = start();
  const dot = await page.findByRole("button", { name: "Mark as read: Question 1?" });
  hold = true;
  listRead();
  await waitFor(() => expect(held).toBeTruthy());
  hold = false;
  fireEvent.click(dot);
  await waitFor(() => expect(readMarks()).toHaveLength(1));
  items = [asked(1, true)];
  held!(Response.json({ items: [asked(1, false)], questionCheck: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(dot.getAttribute("aria-label")).toBe("Mark as unread: Question 1?");

  // A later read tells the state: the gateway made the loop unread again.
  items = [asked(1, false)];
  listRead();
  await page.findByRole("button", { name: "Mark as read: Question 1?" });
});

it("sends the marks of one loop one after the other", async () => {
  atMonday();
  items = [asked(1, false)];
  const pending: (() => void)[] = [];
  routes((url) => url === "/api/me/open-loops/read"
    ? new Promise<Response>((resolve) => pending.push(() => resolve(Response.json({ ok: true })))) : undefined);
  const page = start();
  const dot = await page.findByRole("button", { name: "Mark as read: Question 1?" });
  fireEvent.click(dot);
  fireEvent.click(dot);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(readMarks()).toEqual([marked(1, true)]);
  pending[0]!();
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true), marked(1, false)]));
  expect(dot.getAttribute("aria-label")).toBe("Mark as read: Question 1?");
});

it("shows a loop as unread again when the agent changes the question of a pending mark", async () => {
  atMonday();
  items = [asked(1, false)];
  // The save never answers: the mark is still pending.
  routes((url) => url === "/api/me/open-loops/read" ? new Promise<Response>(() => {}) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Mark as read: Question 1?" }));
  await waitFor(() => expect(readMarks()).toHaveLength(1));
  items = [asked(1, false, { text: "Question 1 again?" })];
  listRead();
  await page.findByRole("button", { name: "Mark as read: Question 1 again?" });
});

it("switches the focused waiting row between read and unread with U", async () => {
  atMonday();
  items = [asked(1, false), main];
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1\?/ });
  expect(root.querySelector(".open-loops-keys")!.textContent).toContain("URead or unread");
  row.focus();
  press("u", { repeat: true });
  press("u", { metaKey: true });
  expect(readMarks()).toEqual([]);
  press("u");
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true)]));
  expect(row.textContent).not.toContain("Unread");
  press("u");
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true), marked(1, false)]));
  expect(document.activeElement).toBe(row);

  // Not on a reply row, and not in a text field.
  page.getByRole("button", { name: /^Twelve crates/ }).focus();
  press("u");
  fireEvent.click(page.getByRole("button", { name: "New task" }));
  const field = page.getByRole("textbox");
  field.focus();
  expect(fireEvent.keyDown(field, { key: "u" })).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(readMarks()).toHaveLength(2);
});

it("closes the open row and then marks it unread with U", async () => {
  atMonday();
  items = [asked(1, true)];
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1\?/ });
  fireEvent.click(row);
  const link = await page.findByRole("link", { name: "Open chat" });
  link.focus();
  press("u");
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(row);
  await waitFor(() => expect(readMarks()).toEqual([marked(1, false)]));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(readMarks()).toHaveLength(1);
  expect(row.textContent).toContain("Unread");
});

it("has Mark as unread as the last link of an open loop, which folds it and focuses its row", async () => {
  atMonday();
  items = [asked(1, false)];
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1\?/ });
  fireEvent.click(row);
  const link = await page.findByRole("button", { name: "Mark as unread" });
  expect(link.parentElement!.lastElementChild).toBe(link);
  expect(link.previousElementSibling!.textContent).toBe("Mark handled");
  expect(within(row.closest("li")!).queryByRole("button", { name: /^Mark as (un)?read:/ })).toBeNull();
  fireEvent.click(link);
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(row);
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true), marked(1, false)]));
  await waitFor(() => expect(status(page).textContent).toBe("Marked as unread"));
});

const onPhone = () => {
  window.matchMedia = vi.fn().mockImplementation((query: string) =>
    ({ matches: query === "(max-width: 768px)", addEventListener() {}, removeEventListener() {} }));
};

it("on a phone, has no dot on a read row, and a tapped dot leaves the focus on the row", async () => {
  onPhone();
  atMonday();
  items = [asked(1, false)];
  routes();
  const page = start();
  const dot = await page.findByRole("button", { name: "Mark as read: Question 1?" });
  dot.focus();
  fireEvent.click(dot);
  expect(page.queryByRole("button", { name: /^Mark as (un)?read:/ })).toBeNull();
  const row = page.getByRole("button", { name: /^Question 1\?/ });
  expect(document.activeElement).toBe(row);

  fireEvent.click(row);
  const full = within(await page.findByRole("dialog", { name: "Question 1?" }));
  const link = full.getByRole("button", { name: "Mark as unread" });
  expect(link.previousElementSibling!.textContent).toBe("Open chat");
  fireEvent.click(link);
  expect(page.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true), marked(1, false)]));
  expect(document.activeElement!.textContent).toMatch(/^Question 1\?/);
});

it("shows a loop of an older linked gateway as unread, and asks for an update instead of a mark", async () => {
  items = [];
  // No `read`: the gateway is older.
  linked([farQuestion]);
  const page = start();
  const update = "Update the gateway “homelab” to mark its items as read.";
  const dot = await page.findByRole("button", { name: "Mark as read: Which disk?" });
  const row = page.getByRole("button", { name: /^Which disk\?.*Unread$/ });
  fireEvent.click(dot);
  expect((await page.findByRole("alert")).textContent).toBe(update);
  fireEvent.click(row);
  await page.findByRole("link", { name: "Open chat" });
  expect(page.queryByRole("button", { name: "Mark as unread" })).toBeNull();
  page.getByRole("link", { name: "Open chat" }).focus();
  press("u");
  expect(row.getAttribute("aria-expanded")).toBe("true");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(outgoing.filter(({ url }) => url.endsWith("/open-loops/read"))).toEqual([]);
});

it("marks a loop of a linked gateway there, with the raw ID", async () => {
  items = [];
  linked([{ ...farQuestion, read: false }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Mark as read: Which disk?" }));
  await waitFor(() => expect(outgoing).toContainEqual(
    { method: "PUT", url: `${lab}/api/me/open-loops/read`, body: { id: "q_1", text: "Which disk?", read: true } }));
});

it("sends no read mark in an impersonated session, and turns the dot off", async () => {
  impersonating = true;
  multiUser = true;
  atMonday();
  items = [asked(1, false)];
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1\?/ });
  const dot = page.getByRole("button", { name: "Mark as read: Question 1?" }) as HTMLButtonElement;
  await waitFor(() => expect(dot.disabled).toBe(true));
  row.focus();
  press("u");
  fireEvent.click(row);
  const link = await page.findByRole("button", { name: "Mark as unread" }) as HTMLButtonElement;
  expect(link.disabled).toBe(true);
  link.parentElement!.querySelector("a")!.focus();
  press("u");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(readMarks()).toEqual([]);
});

it.each([
  ["some read", [asked(1, false), asked(2, false), asked(3, true)],
    "3 items wait for your answer, 2 unread."],
  ["all read", [asked(1, true), asked(2, true)], "2 items wait for your answer, nothing unread."],
  ["some read with a due date", [asked(1, false), asked(2, true, { due: "2027-01-08" })],
    "2 items wait for your answer, 1 unread. 1 is due Friday."],
  ["all read with a due date", [asked(1, true, { due: "2027-01-08" })],
    "1 item waits for your answer, nothing unread. 1 is due Friday."],
])("counts the unread loops in the header, %s", async (_name, list, line) => {
  atMonday();
  items = list;
  routes();
  const page = start();
  expect(await page.findByText(line)).toBeTruthy();
});

it("counts in the header each mark at once", async () => {
  atMonday();
  items = [asked(1, false), asked(2, false)];
  routes();
  const page = start();
  await page.findByText("2 items wait for your answer, the oldest for 19 days.");
  fireEvent.click(page.getByRole("button", { name: "Mark as read: Question 1?" }));
  expect(page.getByText("2 items wait for your answer, 1 unread.")).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: "Mark as read: Question 2?" }));
  expect(page.getByText("2 items wait for your answer, nothing unread.")).toBeTruthy();
  expect(page.getByRole("region", { name: "Waiting for you 2" })).toBeTruthy();
});

const order = (section: HTMLElement) =>
  within(section).getAllByRole("button", { name: /^Mark handled: / })
    .map((circle) => circle.getAttribute("aria-label")!.replace("Mark handled: ", ""));

it("puts unread loops first, and moves no row after a mark, a new text, a new date or a new loop", async () => {
  atMonday();
  const first = [asked(1, true), asked(2, false), asked(3, false, { due: "2027-01-08" }), asked(4, true, { due: "2027-01-05" })];
  items = first;
  routes();
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 4" });
  const placed = ["Question 3?", "Question 2?", "Question 4?", "Question 1?"];
  expect(order(section)).toEqual(placed);
  expect(within(section).getByText("Unread first")).toBeTruthy();

  fireEvent.click(page.getByRole("button", { name: "Mark as read: Question 3?" }));
  // A new text, a new due date, and a new loop that is older than all.
  items = [asked(1, false, { text: "Question 1 again?", due: "2027-01-04" }), first[1], first[2], first[3],
    asked(5, false, { at: monday - 40 * day })];
  listRead();
  await page.findByText("Question 1 again?");
  expect(order(section)).toEqual(["Question 3?", "Question 2?", "Question 4?", "Question 1 again?", "Question 5?"]);
});

it.each([
  ["all unread", false], ["all read", true],
])("keeps the words of the section head when the loops are %s", async (_name, read) => {
  atMonday();
  items = [asked(1, read), asked(2, read, { due: "2027-01-08" })];
  routes();
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 2" });
  expect(within(section).getByText("Due first, then longest wait")).toBeTruthy();
});

it("gives an item that comes back with Undo its old place", async () => {
  atMonday();
  items = [asked(1, true), asked(2, false), asked(3, false)];
  closing();
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 3" });
  fireEvent.click(page.getByRole("button", { name: "Mark handled: Question 2?" }));
  await gone(page, /Question 2\?/);
  fireEvent.click(await page.findByRole("button", { name: "Undo" }));
  await page.findByRole("button", { name: "Mark handled: Question 2?" });
  expect(order(section)).toEqual(["Question 2?", "Question 3?", "Question 1?"]);
});

it("places the rows of a slow linked gateway by the same order when its first list arrives", async () => {
  items = [asked(1, true), asked(2, false)];
  linked([{ ...farQuestion, read: false }]);
  let release!: () => void;
  far.held = new Promise<void>((resolve) => { release = resolve; });
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 2" });
  expect(order(section)).toEqual(["Question 2?", "Question 1?"]);
  release();
  await page.findByText("Which disk?");
  expect(order(section)).toEqual(["Question 2?", "Which disk?", "Question 1?"]);
});

it.each([
  ["sorts the rows again", false, ["Question 2?", "Question 1?"]],
  ["keeps the places under an open loop", true, ["Question 1?", "Question 2?"]],
])("on a return to the tab, %s", async (_name, openLoop, after) => {
  atMonday();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  items = [asked(1, false), asked(2, false)];
  routes();
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 2" });
  if (openLoop) fireEvent.click(page.getByRole("button", { name: /^Question 2\?/ }));
  items = [asked(1, true), asked(2, false)];
  listRead();
  await page.findByRole("button", { name: "Mark as unread: Question 1?" });
  expect(order(section)).toEqual(["Question 1?", "Question 2?"]);
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(order(section)).toEqual(after);
});

it("marks a hidden page only when it is visible, and marks the new question of an open loop", async () => {
  atMonday();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  items = [asked(1, false)];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(readMarks()).toEqual([]);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true)]));

  items = [asked(1, false, { text: "Question 1 again?" })];
  listRead();
  await waitFor(() => expect(readMarks().at(-1)).toEqual({ id: "q_1", text: "Question 1 again?", read: true }));
});

it("marks each loop that Next opens on a phone", async () => {
  onPhone();
  atMonday();
  items = [asked(1, false), asked(2, false)];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true)]));
  fireEvent.click(page.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true), marked(2, true)]));
});

it.each([
  ["a posted item", { id: "l_1", type: "loop", place: { kind: "none" }, key: "gate", text: "Which gate?" }],
  ["a memory loop", { id: "m_1", type: "loop", place: { kind: "memory", opens: "chat" }, text: "Which pallet?" }],
])("marks %s with its dot", async (_name, more) => {
  atMonday();
  items = [asked(1, false, more)];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: `Mark as read: ${more.text}` }));
  await waitFor(() => expect(readMarks()).toEqual([{ id: more.id, text: more.text, read: true }]));
});

it("keeps the last saved state when a later mark fails", async () => {
  atMonday();
  items = [asked(1, false)];
  let marks = 0;
  routes((url) => url === "/api/me/open-loops/read" && ++marks === 2
    ? Response.json({ error: "Gateway is busy" }, { status: 500 }) : undefined);
  const page = start();
  const dot = await page.findByRole("button", { name: "Mark as read: Question 1?" });
  fireEvent.click(dot);
  fireEvent.click(dot);
  await page.findByRole("alert");
  expect(dot.getAttribute("aria-label")).toBe("Mark as unread: Question 1?");
});

it("puts back the state of the newest list when a mark fails after another device changed it", async () => {
  atMonday();
  items = [asked(1, false)];
  let fails = false;
  routes((url) => url === "/api/me/open-loops/read" && fails
    ? Response.json({ error: "Gateway is busy" }, { status: 500 }) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Mark as read: Question 1?" }));
  await waitFor(() => expect(readMarks()).toHaveLength(1));
  items = [asked(1, true)];
  listRead();
  await new Promise((resolve) => setTimeout(resolve, 30));
  // Another device marks it unread.
  items = [asked(1, false)];
  listRead();
  const dot = await page.findByRole("button", { name: "Mark as read: Question 1?" });
  fails = true;
  fireEvent.click(dot);
  await page.findByRole("alert");
  expect(dot.getAttribute("aria-label")).toBe("Mark as read: Question 1?");
});

it("keeps the places of rows with the same wait when the gateway gives them in another order", async () => {
  atMonday();
  const memory = (n: number) => ({ id: "m_" + n, type: "loop", status: "waiting", read: false, agent: orla,
    place: { kind: "memory", opens: "chat" }, text: `Pallet ${n}?`, href: "/chat/orla" });
  items = [memory(1), memory(2)];
  routes();
  const page = start();
  const section = await page.findByRole("region", { name: "Waiting for you 2" });
  const circles = () => within(section).getAllByRole("button", { name: /^Close loop: / })
    .map((circle) => circle.getAttribute("aria-label"));
  const before = circles();
  items = [memory(2), memory(1), asked(3, false)];
  listRead();
  await page.findByRole("button", { name: "Mark as read: Question 3?" });
  expect(circles()).toEqual(before);
});

it("focuses the row of a loop marked unread on a phone, also when it is below Show more", async () => {
  onPhone();
  atMonday();
  items = Array.from({ length: 11 }, (_, i) => asked(i + 1, false));
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 10\?/ }));
  fireEvent.click(page.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(readMarks().at(-1)).toEqual(marked(11, true)));
  fireEvent.click(page.getByRole("button", { name: "Mark as unread" }));
  expect(document.activeElement?.textContent).toMatch(/^Question 11\?/);
});

it("types a u in the reply box of an open waiting row, and does nothing with U under a dialog", async () => {
  atMonday();
  items = [asked(1, true)];
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Question 1\?/ });
  fireEvent.click(row);
  const field = await page.findByRole("textbox");
  field.focus();
  expect(fireEvent.keyDown(field, { key: "u" })).toBe(true);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(row);
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  row.focus();
  press("u");
  dialog.remove();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(readMarks()).toEqual([]);
});

it("gives the update message for U on a loop of an older linked gateway", async () => {
  items = [];
  linked([farQuestion]);
  const page = start();
  (await page.findByRole("button", { name: /^Which disk\?/ })).focus();
  press("u");
  expect((await page.findByRole("alert")).textContent)
    .toBe("Update the gateway “homelab” to mark its items as read.");
  expect(outgoing).toEqual([]);
});

it("marks a loop that Previous opens on a phone", async () => {
  onPhone();
  atMonday();
  items = [asked(1, false), asked(2, false)];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 2\?/ }));
  await waitFor(() => expect(readMarks()).toEqual([marked(2, true)]));
  fireEvent.click(page.getByRole("button", { name: "Previous" }));
  await waitFor(() => expect(readMarks()).toEqual([marked(2, true), marked(1, true)]));
});

it("marks a loop that Reopen opens", async () => {
  atMonday();
  const closed = { id: "q_1", type: "question", agent: orla, place: { kind: "main" }, text: "Question 1?",
    href: "/chat/orla", closed: { at: monday - day, by: "agent", unanswered: true } };
  items = [];
  let open = false;
  routes((url) => {
    if (url === "/api/me/open-loops/handled") { open = true; items = [asked(1, false)]; }
    return url === "/api/me/open-loops" ? Response.json({ items, closed: open ? [] : [closed], questionCheck }) : undefined;
  });
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Closed by agents/ }));
  fireEvent.click(page.getByRole("button", { name: "Reopen: Question 1?" }));
  await waitFor(() => expect(readMarks()).toEqual([marked(1, true)]));
});

it("marks the open row that Undo brings back, when it is unread again", async () => {
  atMonday();
  const first = { ...asked(1, false), place: thread.place };
  items = [first];
  closing([{ id: "th_9", closed: false, generation: 1 }]);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  const marks = () => requests.filter(({ url }) => url === "/api/me/open-loops/read").length;
  await waitFor(() => expect(marks()).toBe(1));
  const links = page.getByRole("link", { name: "Open thread" }).parentElement!;
  fireEvent.click(within(links).getByRole("button", { name: "Close thread" }));
  await gone(page, /Question 1\?/);
  // The gateway gives the reopened question as unread.
  fireEvent.click(await page.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(marks()).toBe(2));
});

it("brings a far row into view when it is marked unread on a phone", async () => {
  onPhone();
  atMonday();
  items = Array.from({ length: 13 }, (_, i) => asked(i + 1, false));
  const seen: string[] = [];
  HTMLElement.prototype.scrollIntoView = function () { seen.push(this.textContent!); };
  onTestFinished(() => { delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView; });
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 10\?/ }));
  for (const n of [11, 12, 13]) {
    fireEvent.click(page.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(readMarks().at(-1)).toEqual(marked(n, true)));
  }
  fireEvent.click(page.getByRole("button", { name: "Mark as unread" }));
  expect(document.activeElement?.textContent).toMatch(/^Question 13\?/);
  expect(seen.at(-1)).toContain("Question 13?");
});

/** A page with one control and a button, as an agent draws it. */
const trashPage = (label = "Empty the Trash") => ["Two old runs are left.", "", "```openui-lang",
  "root = Stack([hint, empty, go])", "$trash = true", 'hint = Text("Two folders hold work.")',
  `empty = Toggle("${label}", $trash)`,
  'go = Button($trash ? "Delete both" : "Keep all", @ToAssistant($trash ? "Empty the Trash." : "Keep the Trash."))',
  "```"].join("\n");
const decide = { id: "q_page", type: "question", status: "waiting", read: false, page: true, agent: orla,
  place: { kind: "thread", thread: { id: "th_9", title: "Cleanup" } }, text: "Can I empty the Trash?",
  at: monday - min, href: "/chat/orla?thread=th_9" };
const decideExchange = (text = trashPage(), message: string | undefined = "m_9") => ({
  request: { author: "You", self: true, text: "Clean up my disk.", at: monday - 2 * min },
  reply: { text, at: monday - min, ...(message && { message }) }, mark: 4,
});
/** The drawn block loads with its first use. */
const control = (page: ReturnType<typeof start>, name = "Empty the Trash") =>
  page.findByRole("checkbox", { name }, { timeout: 5_000 }) as Promise<HTMLInputElement>;
const pressable = (page: ReturnType<typeof start>, name: string) => page.findByRole("button", { name }, { timeout: 5_000 });

it("shows Decide on a question with a page, and opens it with the page in place of the request", async () => {
  atMonday();
  items = [decide, ask(2)];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  const button = await page.findByRole("button", { name: "Decide: Can I empty the Trash?" });
  expect(button.textContent).toBe("Decide");
  expect(page.queryByRole("button", { name: "Decide: Question 2?" })).toBeNull();
  fireEvent.click(button);
  const row = page.getByRole("button", { name: /^Can I empty the Trash\?Orla/ });
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(page.queryByRole("button", { name: /^Decide/ })).toBeNull();
  expect((await control(page)).checked).toBe(true);
  expect(page.getByText("Two folders hold work.")).toBeTruthy();
  expect(page.getByText("Two old runs are left.")).toBeTruthy();
  expect(page.queryByText("Clean up my disk.")).toBeNull();
  expect(page.getAllByText("Can I empty the Trash?")).toHaveLength(1);
  expect(box().placeholder).toBe("Or answer in your own words…");
  expect(document.activeElement).toBe(row);
});

const decideRow = (page: ReturnType<typeof start>) => page.getByRole("button", { name: /^Can I empty the Trash\?Orla/ });
/** Opens the item with a page. Resolves when the page shows. */
async function openDecide(page: ReturnType<typeof start>) {
  fireEvent.click(await page.findByRole("button", { name: "Decide: Can I empty the Trash?" }));
  return control(page);
}

it("sends a press on the page of a reply as its answer: one message, then the item leaves", async () => {
  atMonday();
  items = [decide, ask(2)];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  fireEvent.click(await openDecide(page));
  // Text in the box is not part of a press.
  type(box(), "Not this.");
  const button = await pressable(page, "Keep all");
  fireEvent.click(button);
  fireEvent.click(button);
  await gone(page, /Can I empty the Trash/);
  expect(changes()).toEqual([
    { method: "POST", url: "/api/agents/orla/messages", body: {
      sessionId: "thread:th_9", clientSendId: anyId, message: "Keep the Trash.",
      answer: { to: { message: "m_9" }, values: { $trash: false } },
    } },
    { method: "PUT", url: "/api/me/open-loops/handled", body: { id: "q_page", at: decide.at, handled: true } },
  ]);
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(link(page, "Open thread")!.getAttribute("href")).toBe("/chat/orla?thread=th_9");
});

it("says that a page was answered in the chat when the gateway has the answer, and the item leaves", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing([], (url) => url.endsWith("/messages") ? Response.json({
    error: "This page already has an answer", answered: { button: "go", sentence: "Keep the Trash.", values: {}, at: monday },
  }, { status: 409 }) : undefined);
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  await waitFor(() => expect(status(page).textContent).toBe("Already answered in the chat"));
  await gone(page, /Can I empty the Trash/);
  expect(changes().map(({ url }) => url)).toEqual(["/api/agents/orla/messages", "/api/me/open-loops/handled"]);
  expect(status(page).textContent).toBe("Already answered in the chat");
});

const orchard = { id: "orchard", name: "Orchard" };
const roomPage = { ...decide, href: "/rooms/orchard", place: { kind: "room", room: orchard } };
const roomThreadPage = { ...decide, href: "/rooms/orchard?thread=th_1",
  place: { kind: "room-thread", room: orchard, thread: { id: "th_1", title: "Crate sizes" } } };
const roomSent = { clientSendId: anyId, message: "Empty the Trash.",
  answer: { to: { message: "r_9" }, values: { $trash: true } } };
const roomExchange = () => decideExchange(trashPage(), "r_9");

it.each([
  ["a room", roomPage, "/api/rooms/orchard/messages"],
  ["a room thread", roomThreadPage, "/api/rooms/orchard/threads/th_1/messages"],
])("sends a press on the page of %s to it, as its answer", async (_name, item, url) => {
  atMonday();
  items = [item];
  exchanges = { q_page: roomExchange() };
  closing();
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  await gone(page, /Can I empty the Trash/);
  expect(changes()).toEqual([
    { method: "POST", url, body: roomSent },
    { method: "PUT", url: "/api/me/open-loops/handled", body: { id: "q_page", at: item.at, handled: true } },
  ]);
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
});

it("says that a room page was answered in the room, and the item leaves", async () => {
  atMonday();
  items = [roomPage];
  exchanges = { q_page: roomExchange() };
  closing([], (url) => url.endsWith("/messages") ? Response.json({
    error: "This block already has an answer", answered: { by: { id: "u2", name: "Rosa" }, at: monday, values: {} },
  }, { status: 409 }) : undefined);
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  await waitFor(() => expect(status(page).textContent).toBe("Already answered in the room"));
  await gone(page, /Can I empty the Trash/);
  expect(changes().map(({ url }) => url)).toEqual(["/api/rooms/orchard/messages", "/api/me/open-loops/handled"]);
  expect(status(page).textContent).toBe("Already answered in the room");
});

it("keeps a room item with its choices and the reason below the button when the agent is away", async () => {
  atMonday();
  items = [roomPage];
  exchanges = { q_page: roomExchange() };
  closing([], (url) => url.endsWith("/messages")
    ? Response.json({ error: "Orla is not available in this room now." }, { status: 409 }) : undefined);
  const page = start();
  fireEvent.click(await openDecide(page));
  fireEvent.click(await pressable(page, "Keep all"));
  const failure = await page.findByText("Orla is not available in this room now.", { selector: ".drawn-block [role=alert]" });
  expect(failure.previousElementSibling!.textContent).toBe("Keep all");
  expect(decideRow(page).getAttribute("aria-expanded")).toBe("true");
  expect((await control(page)).checked).toBe(false);
  expect(changes().map(({ url }) => url)).toEqual(["/api/rooms/orchard/messages"]);
});

it("shows who answered the page of a room reply, with its controls off", async () => {
  atMonday();
  items = [{ ...roomPage, id: "i-page", type: "reply", status: "new", page: undefined }];
  exchanges = { "i-page": { ...roomExchange(), reply: { ...roomExchange().reply,
    answered: { by: { id: "u2", name: "Rosa" }, at: monday, values: { $trash: false } } } } };
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Can I empty the Trash\?/ }));
  await page.findByText("Answered by Rosa", {}, { timeout: 5_000 });
  expect(posts()).toEqual([]);
});

it("draws a posted page in a room, and sends its press there as one message with no block source", async () => {
  atMonday();
  items = [{ ...roomPage, key: "cleanup" }];
  exchanges = { q_page: { reply: { text: trashPage(), at: monday - min }, place: { kind: "room", room: "orchard" } } };
  closing();
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  await gone(page, /Can I empty the Trash/);
  expect(changes().map(({ url }) => url)).toEqual(["/api/rooms/orchard/messages", "/api/me/open-loops/handled"]);
  const sent = changes()[0]!.body as { message: string; answer?: unknown };
  expect(sent.answer).toBeUndefined();
  expect(sent.message).toMatch(/^@orla Empty the Trash\./);
  expectPlainQuote(sent.message);
});

it("draws no room page in a private row of a posted item that moved to a room", async () => {
  atMonday();
  items = [postedPage];
  exchanges = { q_page: { ...postedExchange(), place: { kind: "room", room: "orchard" } } };
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Can I empty the Trash\?/ }));
  await page.findByText(/Couldn’t load this exchange/);
  expect(page.queryByRole("checkbox")).toBeNull();
});

it("names the agent and the room in the head of a room page, without the word between them", async () => {
  atMonday();
  items = [roomPage];
  exchanges = { q_page: roomExchange() };
  closing();
  const page = start();
  await openDecide(page);
  expect(decideRow(page).querySelector(".open-loops-place")!.textContent).toBe("OrlaOrchard");
});

it("reopens a closed thread to take the answer of a page", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  let closed = true;
  closing([], (url) => {
    if (url.endsWith("/threads/th_9/reopen")) closed = false;
    return url.endsWith("/messages") && closed ? Response.json({ error: "Thread is closed" }, { status: 409 }) : undefined;
  });
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  await gone(page, /Can I empty the Trash/);
  expect(changes().map(({ url }) => url)).toEqual(["/api/agents/orla/messages", "/api/agents/orla/threads/th_9/reopen",
    "/api/agents/orla/messages", "/api/me/open-loops/handled"]);
});

it("brings a failed press back with its choices and the error below the button, and a retry sends one message", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  let down = true;
  closing([], (url) => down && url.endsWith("/messages")
    ? Response.json({ error: "The gateway is busy." }, { status: 500 }) : undefined);
  const page = start();
  fireEvent.click(await openDecide(page));
  fireEvent.click(await pressable(page, "Keep all"));
  const failure = await page.findByText("The gateway is busy.", { selector: ".drawn-block [role=alert]" });
  expect(failure.previousElementSibling!.textContent).toBe("Keep all");
  expect(decideRow(page).getAttribute("aria-expanded")).toBe("true");
  expect((await control(page)).checked).toBe(false);
  expect(page.getAllByRole("alert")).toEqual([failure]);

  // The choices stay when the row closes and opens, and over a page change.
  fireEvent.click(decideRow(page));
  expect(decideRow(page).textContent).toContain("Not sent");
  fireEvent.click(decideRow(page));
  expect((await control(page)).checked).toBe(false);
  fireEvent.click(within(page.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "Chats" }));
  fireEvent.click(within(page.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: /^Open loops/ }));
  // A failed row comes back open.
  await waitFor(() => expect(decideRow(page).getAttribute("aria-expanded")).toBe("true"));
  expect((await control(page)).checked).toBe(false);

  fireEvent.click(await pressable(page, "Keep all"));
  await waitFor(() => expect(posts()).toHaveLength(2));
  await waitFor(async () => {
    expect(page.getByText("The gateway is busy.", { selector: ".drawn-block [role=alert]" })).toBeTruthy();
    expect((await control(page)).disabled).toBe(false);
  });
  down = false;
  fireEvent.click(await control(page));
  fireEvent.click(await pressable(page, "Delete both"));
  await gone(page, /Can I empty the Trash/);
  const ids = posts().map(({ body }) => (body as { clientSendId: string }).clientSendId);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});

it("starts a page with its own values when its source is new", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  fireEvent.click(await openDecide(page));
  fireEvent.click(decideRow(page));
  fireEvent.click(decideRow(page));
  expect((await control(page)).checked).toBe(false);
  fireEvent.click(decideRow(page));
  exchanges = { q_page: decideExchange(trashPage("Empty it all")) };
  fireEvent.click(decideRow(page));
  expect((await control(page, "Empty it all")).checked).toBe(true);
});

const postedPage = { ...decide, key: "cleanup", place: { kind: "none" }, href: "/chat/orla" };
const postedExchange = () => ({ reply: { text: trashPage(), at: monday - min } });
/** What the page said, as a quote: its words, and no source of the block. */
function expectPlainQuote(message: string) {
  expect(message).toContain("> **Orla:** Two old runs are left.");
  expect(message).toContain("> Two folders hold work.");
  expect(message).toContain("Empty the Trash");
  expect(message).not.toMatch(/openui-lang|root =|\$trash/);
}

it.each([
  ["without a chat, in a new thread", { kind: "none" }, "/api/agents/orla/threads"],
  ["with a chat, in that chat", { kind: "main" }, "/api/agents/orla/messages"],
])("sends a press on a posted page %s, with the sentence and then the page as plain text", async (_name, place, url) => {
  atMonday();
  items = [{ ...postedPage, place }];
  exchanges = { q_page: postedExchange() };
  closing([], (asked) => asked === "/api/agents/orla/threads" && requests.at(-1)?.method === "POST"
    ? Response.json({ id: "th_new" }, { status: 201 }) : undefined);
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  await gone(page, /Can I empty the Trash/);
  const [sent, mark] = changes() as unknown as { url: string; body: { message: string; answer?: unknown; thread?: string } }[];
  expect(sent!.url).toBe(url);
  expect(sent!.body.message.startsWith("Empty the Trash.\n\n> ")).toBe(true);
  expect(sent!.body.message).toContain("Key: cleanup");
  expect(sent!.body.answer).toBeUndefined();
  expectPlainQuote(sent!.body.message);
  expect(mark!.url).toBe("/api/me/open-loops/handled");
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  // A thread that starts now has no link yet.
  if (place.kind === "none") expect(link(page, "Open chat")).toBeNull();
  else expect(link(page, "Open chat")!.getAttribute("href")).toBe("/chat/orla");
});

it("redirects an item with a page with its plain text, not with the block", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  dispatching();
  const page = start();
  await openDecide(page);
  type(box(), "Please take this.");
  await waitFor(() => expect(picker().hasAttribute("disabled")).toBe(false));
  fireEvent.click(picker());
  await waitFor(() => expect(page.getAllByRole("menuitemradio")).toHaveLength(2));
  press("Escape");
  pickAgent("Orla", "Bram");
  expect(box("Bram").placeholder).toBe("Tell Bram what to do");
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await gone(page, /Can I empty the Trash/);
  const [sent] = threadPosts();
  expect(sent!.url).toBe("/api/agents/bram/threads");
  expectPlainQuote((sent!.body as { message: string }).message);
});

const movedToRoom = { ...decide, text: "Can I empty it all?", at: monday, href: "/rooms/orchard?thread=th_1",
  place: { kind: "room-thread", room: { id: "orchard", name: "Orchard" }, thread: { id: "th_1", title: "Crate sizes" } } };
const exchangeReads = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/exchange?id=")).length;
/** The agent posts again under the same key, and the page reads it. */
// A room gets plain text only.
async function postAgain(item: object = movedToRoom, next: object = { reply: { text: "Empty it all?", at: monday } }) {
  items = [item];
  exchanges = { q_page: next };
  const before = exchangeReads();
  listRead();
  await waitFor(() => expect(exchangeReads()).toBeGreaterThan(before));
}
const updated = (page: ReturnType<typeof start>) => page.queryByRole("button", { name: "Updated, reopen" });

it("keeps the shown question, page, place and choices when the agent posts again, and answers the old one", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  fireEvent.click(await openDecide(page));
  await postAgain();
  await waitFor(() => expect(updated(page)).toBeTruthy());
  expect(page.getByText("Can I empty the Trash?")).toBeTruthy();
  expect(page.queryByText("Can I empty it all?")).toBeNull();
  expect((await control(page)).checked).toBe(false);
  expect(link(page, "Open thread")!.getAttribute("href")).toBe("/chat/orla?thread=th_9");
  fireEvent.click(await pressable(page, "Keep all"));
  await gone(page, /Can I empty/);
  expect(posts()).toEqual([{ method: "POST", url: "/api/agents/orla/messages", body: {
    sessionId: "thread:th_9", clientSendId: anyId, message: "Keep the Trash.",
    answer: { to: { message: "m_9" }, values: { $trash: false } },
  } }]);
});

it("sends a typed reply to the shown private chat after a second post moved the item to a room", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  await openDecide(page);
  await postAgain();
  type(box(), "Leave it.");
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await gone(page, /Can I empty/);
  expect(changes()[0]).toEqual({ method: "POST", url: "/api/agents/orla/messages",
    body: { sessionId: "thread:th_9", clientSendId: anyId, message: "Leave it." } });
});

it.each([
  ["the line above the page", (page: ReturnType<typeof start>) => fireEvent.click(updated(page)!)],
  ["a close and an open of the row", (page: ReturnType<typeof start>) => {
    fireEvent.click(decideRow(page));
    fireEvent.click(page.getByRole("button", { name: /^Can I empty it all\?Orla/ }));
  }],
])("shows the new version with its start values after %s", async (_name, reopenItem) => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  fireEvent.click(await openDecide(page));
  await postAgain({ ...decide, text: "Can I empty it all?" }, decideExchange(trashPage("Empty it all"), "m_10"));
  await waitFor(() => expect(updated(page)).toBeTruthy());
  reopenItem(page);
  expect((await control(page, "Empty it all")).checked).toBe(true);
  expect(page.getByText("Can I empty it all?")).toBeTruthy();
  expect(updated(page)).toBeNull();
});

it("draws a page in New replies, with no Decide, and takes its answer", async () => {
  atMonday();
  items = [{ ...decide, id: "i-page", type: "reply", status: "new", page: undefined, place: { kind: "main" } }];
  exchanges = { "i-page": decideExchange() };
  closing();
  const page = start();
  const opener = await page.findByRole("button", { name: /^Can I empty the Trash\?/ });
  expect(page.queryByRole("button", { name: /^Decide/ })).toBeNull();
  fireEvent.click(opener);
  await control(page);
  // Without a page flag, the item keeps the layout of today.
  expect(page.getByText("Clean up my disk.")).toBeTruthy();
  fireEvent.click(await pressable(page, "Delete both"));
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect((posts()[0]!.body as { answer: unknown }).answer).toEqual({ to: { message: "m_9" }, values: { $trash: true } });
});

it("shows the page with its controls and its button off in an impersonated session", async () => {
  atMonday();
  impersonating = true;
  multiUser = true;
  items = [decide];
  exchanges = { q_page: decideExchange() };
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Decide: Can I empty the Trash?" }));
  expect((await control(page)).disabled).toBe(true);
  const button = await pressable(page, "Delete both");
  expect(button.getAttribute("aria-disabled")).toBe("true");
});

it("shows the fallback, the question and the reply box for a broken page, and takes a typed answer", async () => {
  atMonday();
  items = [{ ...decide, page: undefined }];
  exchanges = { q_page: decideExchange('Pick one.\n\n```openui-lang\nroot = Stack([go]\ngo = Button("Go\n```') };
  closing();
  const page = start();
  const opener = await page.findByRole("button", { name: /^Can I empty the Trash\?/ });
  expect(page.queryByRole("button", { name: /^Decide/ })).toBeNull();
  fireEvent.click(opener);
  await page.findByText("This visual could not be drawn.", {}, { timeout: 5_000 });
  expect(root.textContent).not.toContain("openui-lang");
  expect(root.textContent).not.toContain("root = Stack");
  expect(page.getAllByText("Can I empty the Trash?").length).toBeGreaterThan(0);
  type(box(), "The second one.");
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await gone(page, /Can I empty/);
  expect((posts()[0]!.body as { message: string }).message).toBe("The second one.");
});

it("keeps the reply box of an item with a page below the page at phone width, not in the dock", async () => {
  onPhone();
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Decide: Can I empty the Trash?" }));
  const dialog = page.getByRole("dialog");
  await control(page);
  const scroll = dialog.querySelector(".open-loops-scroll")!;
  expect(scroll.contains(box())).toBe(true);
  expect(within(scroll as HTMLElement).getByRole("heading", { name: "Can I empty the Trash?" })).toBeTruthy();
  expect(page.queryByText("Clean up my disk.")).toBeNull();
  expect(document.activeElement).toBe(page.getByRole("button", { name: "Back to the list" }));
  // The box is after the page and before the links, so nothing covers the button.
  const button = await pressable(page, "Delete both");
  expect(button.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(box().compareDocumentPosition(link(page, "Open thread")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(button);
  await gone(page, /Can I empty/);
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(link(page, "Open thread")!.getAttribute("href")).toBe("/chat/orla?thread=th_9");
});

it.each([
  ["a page of a reply", decide, decideExchange, { sessionId: "thread:th_9", clientSendId: anyId,
    message: "Empty the Trash.", answer: { to: { message: "m_9" }, values: { $trash: true } } }],
  ["a posted page", { ...postedPage, place: { kind: "main" } }, postedExchange, { sessionId: "durable-main",
    clientSendId: anyId, message: expect.stringMatching(/^Empty the Trash\.\n\n> \*\*Grug:\*\* Two old runs/) }],
])("takes the answer of %s of a linked gateway there", async (_name, local, exchanged, body) => {
  atMonday();
  items = [];
  linked([fromLab({ ...local, id: "q_page@homelab", agent: grug, href: "/chat/grug%40homelab" })]);
  exchanges = { "homelab/q_page": exchanged() };
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  // Read marks are not part of the answer.
  const answers = () => outgoing.filter(({ url }) => /\/(messages|handled)$/.test(url));
  await waitFor(() => expect(answers()).toHaveLength(2));
  expect(answers()).toEqual([
    { method: "POST", url: "/api/agents/grug%40homelab/messages", body },
    { method: "PUT", url: `${lab}/api/me/open-loops/handled`,
      body: { id: "q_page", at: local.at, handled: true } },
  ]);
});

const farOrchard = { kind: "room", room: { id: "orchard@homelab", name: "Orchard" } };
it.each([
  ["a page of a room reply", {}, roomExchange, { message: "Empty the Trash.",
    answer: { to: { message: "r_9" }, values: { $trash: true } } }],
  ["a posted room page", { key: "cleanup" },
    () => ({ reply: { text: trashPage(), at: monday - min }, place: { kind: "room", room: "orchard" } }),
    { message: expect.stringMatching(/^@grug Empty the Trash\./) }],
])("takes the answer of %s of a linked gateway in its room", async (_name, extra, exchanged, body) => {
  atMonday();
  items = [];
  linked([fromLab({ ...roomPage, ...extra, id: "q_page@homelab", agent: grug, href: "/rooms/homelab/orchard", place: farOrchard })]);
  exchanges = { "homelab/q_page": exchanged() };
  const page = start();
  await openDecide(page);
  fireEvent.click(await pressable(page, "Delete both"));
  const messages = () => outgoing.filter(({ url }) => url.endsWith("/messages"));
  await waitFor(() => expect(messages()).toHaveLength(1));
  expect(messages()[0]).toMatchObject({ url: `${lab}/api/rooms/orchard/messages`, body });
});

it("says where a typed reply to an item with a page went", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  await openDecide(page);
  type(box(), "Later.");
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(link(page, "Open thread")!.getAttribute("href")).toBe("/chat/orla?thread=th_9");
});

const staleRoom = { ...postedPage, page: undefined, href: "/rooms/orchard",
  place: { kind: "room", room: { id: "orchard", name: "Orchard" } } };

it("draws no page in a row that the list still places in a room, so no private page goes there", async () => {
  atMonday();
  items = [staleRoom];
  // The agent posted again in private: the exchange gives the new place.
  exchanges = { q_page: { ...postedExchange(), place: { kind: "none" } } };
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Can I empty the Trash\?/ }));
  await page.findByText(/Couldn’t load this exchange/);
  expect(page.queryByRole("checkbox")).toBeNull();
  expect(page.queryByRole("button", { name: "Delete both" })).toBeNull();
  items = [postedPage];
  listRead();
  expect((await control(page)).checked).toBe(true);
  expect(changes()).toEqual([]);
});

it("sends no typed reply from a room row of a posted item that moved to a private chat", async () => {
  atMonday();
  items = [staleRoom];
  exchanges = { q_page: { ...postedExchange(), place: { kind: "none" } } };
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Can I empty the Trash\?/ }));
  await page.findByText(/Couldn’t load this exchange/);
  type(box(), "Yes, do it.");
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await page.findByText("This question moved. Send again when the list shows its new place.", { selector: "[role=alert]" });
  expect(changes()).toEqual([]);
  expect(box().value).toBe("Yes, do it.");
});

it("asks once more before a text that was typed in private goes to a room", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing();
  const page = start();
  await openDecide(page);
  type(box(), "My bank code is in the Trash.");
  await postAgain(movedToRoom, { reply: { text: "Rooms show text.", at: monday } });
  await waitFor(() => expect(updated(page)).toBeTruthy());
  fireEvent.click(updated(page)!);
  await page.findByText("Rooms show text.");
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await page.findByText("This question is now in #Orchard. Send again to post your text there.");
  expect(changes()).toEqual([]);
  expect(box().value).toBe("My bank code is in the Trash.");
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(changes()[0]?.url).toBe("/api/rooms/orchard/threads/th_1/messages"));
});

it("keeps the shown source and links when a second post changes only the source", async () => {
  atMonday();
  const source = { url: "https://example.test/one", title: "Plan one" };
  items = [{ ...postedPage, source }];
  exchanges = { q_page: postedExchange() };
  closing();
  const page = start();
  await openDecide(page);
  await postAgain({ ...postedPage, source: { url: "https://example.test/two", title: "Plan two" } }, postedExchange());
  await waitFor(() => expect(updated(page)).toBeTruthy());
  expect(link(page, "Open Plan one")!.getAttribute("href")).toBe("https://example.test/one");
  expect(link(page, "Open Plan two")).toBeNull();
});

it("uses a new send ID when only the values of a press change", async () => {
  atMonday();
  const text = ['```openui-lang', 'root = Stack([t, go])', '$big = false', 't = Toggle("All beds", $big)',
    'go = Button("Water")', '```'].join("\n");
  items = [decide];
  exchanges = { q_page: decideExchange(text) };
  closing([], (url) => url.endsWith("/messages") ? Response.json({ error: "Busy." }, { status: 500 }) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: "Decide: Can I empty the Trash?" }));
  await control(page, "All beds");
  const pressAndWait = async (count: number) => {
    fireEvent.click(await pressable(page, "Water"));
    await waitFor(() => expect(posts()).toHaveLength(count));
    await waitFor(async () => expect((await control(page, "All beds")).disabled).toBe(false));
  };
  await pressAndWait(1);
  await pressAndWait(2);
  fireEvent.click(await control(page, "All beds"));
  await pressAndWait(3);
  const ids = posts().map(({ body }) => (body as { clientSendId: string }).clientSendId);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[1]);
});

it("presses a posted page to its private chat after a second post moved it to a room", async () => {
  atMonday();
  items = [{ ...postedPage, place: { kind: "main" } }];
  exchanges = { q_page: postedExchange() };
  closing();
  const page = start();
  await openDecide(page);
  await postAgain({ ...staleRoom, text: "Can I empty it all?" }, { reply: { text: "Rooms show text.", at: monday } });
  await waitFor(() => expect(updated(page)).toBeTruthy());
  fireEvent.click(await pressable(page, "Delete both"));
  await gone(page, /Can I empty/);
  expect(changes()[0]!.url).toBe("/api/agents/orla/messages");
  expect((changes()[0]!.body as { message: string }).message).toContain("> **Orla:** Two old runs are left.");
  expect(changes().filter(({ url }) => url.startsWith("/api/rooms/"))).toEqual([]);
});

/** Holds the next exchange read, until the test gives its answer. */
function heldExchange() {
  let hold = false;
  let answer!: (body: object) => void;
  const held = new Promise<Response>((resolve) => { answer = (body) => resolve(Response.json(body)); });
  closing([], (url) => {
    if (!hold || !url.includes("/exchange?")) return undefined;
    hold = false;
    return held;
  });
  return { next: () => { hold = true; }, answer };
}
const privatePosted = { ...postedPage, place: { kind: "main" } };
const roomPosted = { ...staleRoom, text: "Can I empty it all?" };
const roomText = { reply: { text: "Rooms show text.", at: monday } };

it.each([
  ["the first read of the row", false],
  ["a read under a shown page", true],
])("drops a private page that arrives after the item moved to a room, in %s", async (_name, shown) => {
  atMonday();
  items = [privatePosted];
  exchanges = { q_page: postedExchange() };
  const read = heldExchange();
  const page = start();
  const opener = await page.findByRole("button", { name: "Decide: Can I empty the Trash?" });
  if (shown) {
    fireEvent.click(opener);
    await control(page);
    read.next();
    listRead();
  } else {
    read.next();
    fireEvent.click(opener);
  }
  const before = exchangeReads();
  await waitFor(() => expect(exchangeReads()).toBeGreaterThanOrEqual(shown ? before + 1 : 1));
  items = [roomPosted];
  exchanges = { q_page: roomText };
  // The list read starts a moment after the nudge.
  const listReads = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/me/open-loops").length;
  const lists = listReads();
  listRead();
  await waitFor(() => expect(listReads()).toBeGreaterThan(lists));
  await new Promise((resolve) => setTimeout(resolve, 100));
  read.answer({ reply: { text: trashPage("Private choice"), at: monday } });
  if (shown) {
    await waitFor(() => expect(updated(page)).toBeTruthy(), { timeout: 3_000 });
    fireEvent.click(updated(page)!);
  }
  await page.findByText("Rooms show text.");
  expect(page.queryByRole("checkbox", { name: "Private choice" })).toBeNull();
});

it.each([
  ["a file", (page: ReturnType<typeof start>) => fireEvent.change(page.getByLabelText("Choose attachments"),
    { target: { files: [new File(["x"], "note.txt", { type: "text/plain" })] } })],
  ["another agent and back", () => { pickAgent("Orla in #Orchard", "Bram"); pickAgent("Bram", "Orla"); }],
])("still asks once more for a private text after %s in a room", async (_name, change) => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  dispatching();
  const page = start();
  await openDecide(page);
  type(box(), "Private words.");
  await postAgain();
  await waitFor(() => expect(updated(page)).toBeTruthy());
  fireEvent.click(updated(page)!);
  await page.findByText("Empty it all?", { selector: ".open-loops-reply p" });
  await waitFor(() => expect(picker("Orla in #Orchard").hasAttribute("disabled")).toBe(false));
  change(page);
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await page.findByText("This question is now in #Orchard. Send again to post your text there.");
  expect(posts()).toEqual([]);
});

it("shows the room warning also after a failed press", async () => {
  atMonday();
  items = [decide];
  exchanges = { q_page: decideExchange() };
  closing([], (url) => url.endsWith("/messages") ? Response.json({ error: "Busy." }, { status: 500 }) : undefined);
  const page = start();
  await openDecide(page);
  type(box(), "Private words.");
  fireEvent.click(await pressable(page, "Delete both"));
  await page.findByText("Busy.", { selector: ".drawn-block [role=alert]" });
  await waitFor(() => expect(box().readOnly).toBe(false));
  await postAgain();
  await waitFor(() => expect(updated(page)).toBeTruthy());
  fireEvent.click(updated(page)!);
  await page.findByText("Empty it all?", { selector: ".open-loops-reply p" });
  // The head follows with the next list read.
  await page.findByText("Can I empty it all?", {}, { timeout: 3_000 });
  fireEvent.click(page.getByRole("button", { name: "Send" }));
  await page.findByText("This question is now in #Orchard. Send again to post your text there.");
});

// Last: it turns continuous sessions off.
it("is not available without continuous sessions", async () => {
  durable = false;
  routes();
  await saveDurableMode(false);
  const page = start();
  await page.findByRole("heading", { name: "Open loops isn’t available" });
  expect(page.getByRole("link", { name: "Open Settings" }).getAttribute("href")).toBe("/settings/general");
  expect(within(page.getByRole("navigation", { name: "Primary" })).queryByRole("link", { name: "Open loops" })).toBeNull();
});
