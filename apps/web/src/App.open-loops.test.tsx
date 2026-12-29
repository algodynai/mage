// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { roomMentions } from "@mage/shared/room-mentions";
import { saveDurableMode } from "./api/durable-mode";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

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
    if (url === "/api/me/sidebar-order") return Response.json({ agentIds: [] });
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

// The circle of a row has a name and no text.
const rows = (section: HTMLElement) =>
  within(section).getAllByRole("button").map((button) => button.textContent).filter(Boolean);

it("lists the new replies, the working agents and the quiet threads, from a rail entry above Chats", async () => {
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
  const still = page.getByRole("button", { name: /Still open/ });
  expect(still.textContent).toBe("Still open11 quiet thread");
  fireEvent.click(still);
  expect(page.getByRole("button", { name: /^Ladder repair/ }).textContent).toBe("Ladder repairthreadOrla49 d");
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

it("marks a room thread when another row opens, and shows the thread as quiet", async () => {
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
  await waitFor(() => expect(page.getByRole("button", { name: /Still open/ }).textContent).toContain("2 quiet threads"));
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

it("closes the open thread with its group, and gives the focus to a group that appears", async () => {
  items = [main];
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  exchanges["i-quiet"] = exchange("The ladder is fixed.", quiet.at);
  routes();
  const page = start();
  const row = await page.findByRole("button", { name: /^Twelve crates/ });
  row.focus();
  fireEvent.click(row);
  await waitFor(() => expect(agentMarks()).toHaveLength(1));
  const reads = vi.mocked(fetch).mock.calls.length;
  items = [{ ...main, type: "thread", status: "quiet", text: "Crate count" }];
  listRead();
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(reads));
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The open row is still a reply, so there is no quiet group yet.
  expect(page.queryByRole("button", { name: /Still open/ })).toBeNull();
  fireEvent.click(row);
  const still = page.getByRole("button", { name: /Still open/ });
  expect(document.activeElement).toBe(still);
  items = [quiet];
  listRead();
  fireEvent.click(still);
  fireEvent.click(await page.findByRole("button", { name: /^Ladder repair/ }));
  await page.findByText("The ladder is fixed.");
  fireEvent.click(still);
  fireEvent.click(still);
  expect(page.getByRole("button", { name: /^Ladder repair/ }).getAttribute("aria-expanded")).toBe("false");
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
const question = (n: number, age: number, due?: string) => ({ id: "q_" + n, type: "question", status: "waiting",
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
  expect(document.activeElement?.textContent).toBe("Question 11?Orla9 d");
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
  expect(page.getByText("1 item waits for your answer, the oldest for 12 minutes.")).toBeTruthy();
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

it("moves the focus to the first hidden question, also when the open row moved below the tenth", async () => {
  atMonday();
  items = Array.from({ length: 12 }, (_, i) => question(i + 1, (20 - i) * day));
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 1\?/ }));
  const [first, ...rest] = items;
  items = [...rest.slice(0, 10), first, rest[10]].map((item, i) => ({ ...(item as object), at: monday - (20 - i) * day }));
  listRead();
  await page.findByRole("button", { name: "Show 1 more" });
  fireEvent.click(page.getByRole("button", { name: "Show 1 more" }));
  expect(document.activeElement?.textContent).toMatch(/^Question 12\?/);
});

it("marks the rail on another page while a question waits", async () => {
  routes();
  const page = start("/settings/general");
  const rail = within(await page.findByRole("navigation", { name: "Primary" }));
  const link = await rail.findByRole("link", { name: "Open loops" });
  await waitFor(() => expect(sockets.some((socket) => socket.onmessage)).toBe(true));
  waiting = true;
  activityFrame();
  await waitFor(() => expect(link.getAttribute("aria-label")).toBe("Open loops, Waiting for you"));
  expect(within(link).getByRole("img", { name: "Waiting for you" })).toBeTruthy();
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
    if (method !== "GET") requests.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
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
  // The next item of the section opens and takes the focus.
  const next = page.getByRole("button", { name: /^Orla/ });
  expect(next.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(box());
  expect(within(box().closest("li")!).getByText("Question 2?")).toBeTruthy();

  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await page.findByRole("region", { name: "Waiting for you 12" });
  expect(changes().slice(1)).toEqual([
    { method: "POST", url: `${path}/${threadId}/reopen`, body: {} },
    handledBody(asked(1), false), handledBody(asked(12), false),
  ]);
  // The row that was open comes back open.
  const back = page.getAllByRole("button", { name: /^Orla/ })[0]!;
  expect(back.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(back);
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
  items = [ask(1), main, quiet];
  closing();
  const page = start();
  const first = await page.findByRole("button", { name: /^Question 1\?/ });
  fireEvent.click(page.getByRole("button", { name: /^Still open/ }));
  const second = page.getByRole("button", { name: /^Twelve crates/ });
  const third = page.getByRole("button", { name: /^Ladder repair/ });
  press("j");
  expect(document.activeElement).toBe(first);
  press("j");
  press("j");
  expect(document.activeElement).toBe(third);
  press("j");
  press("k");
  expect(document.activeElement).toBe(second);
  // Enter is the key of a native button: it opens the row, which a click does here.
  expect(second.tagName).toBe("BUTTON");
  fireEvent.click(second);
  page.getByRole("link", { name: "Open chat" }).focus();
  press("Escape");
  expect(second.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(second);

  for (const held of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) press("e", held);
  press("E", { shiftKey: true });
  press("j", { metaKey: true });
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  press("j");
  expect(document.activeElement).toBe(field);
  field.remove();
  second.focus();
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  press("e");
  press("j");
  expect(document.activeElement).toBe(second);
  dialog.remove();
  expect(changes()).toEqual([]);

  // E from a link inside the open row.
  fireEvent.click(second);
  page.getByRole("link", { name: "Open chat" }).focus();
  press("e");
  await gone(page, /Twelve crates/);
  expect(changes()).toEqual([handledBody(main, true)]);
  // It was the last row of its section: the focus rule of a row that leaves applies, and nothing opens.
  await waitFor(() => expect(document.activeElement).toBe(page.getByRole("button", { name: /^Still open/ })));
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

it("opens the first remaining item after the last one of the section", async () => {
  atMonday();
  items = [ask(1), ask(2), main];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Question 2\?/ }));
  page.getAllByRole("button", { name: /^Orla/ })[0]!.focus();
  press("e");
  await gone(page, /Question 2\?/);
  const open = page.getAllByRole("button", { name: /^Orla/ })[0]!;
  expect(open.getAttribute("aria-expanded")).toBe("true");
  expect(within(open.closest("li")!).getByText("Question 1?")).toBeTruthy();
  expect(document.activeElement).toBe(box());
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
  await vi.advanceTimersByTimeAsync(300);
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

it("answers a Main question in its row: the item leaves and the next one opens with the focus in its box", async () => {
  atMonday();
  items = [ask(1), ask(2)];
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
  expect(document.activeElement).toBe(box());
  expect(within(box().closest("li")!).getByText("Question 2?")).toBeTruthy();
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(page.queryByRole("button", { name: "Undo" })).toBeNull();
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
  expect((await page.findByRole("alert")).textContent).toBe("Couldn’t send to Orla");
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
    expect((await page.findByRole("alert")).textContent).toContain("Use this command in the chat.");
    expect(box(name).value).toBe(command);
    expect(changes()).toEqual([]);
  });
const row = (page: ReturnType<typeof start>, name: RegExp) => page.getByRole("button", { name });
const nextRead = async () => {
  listRead();
  await new Promise((resolve) => setTimeout(resolve, 300));
};

it("keeps the unsent text of each item through other rows and a closed Still open group", async () => {
  items = [main, quiet];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(row(page, /^Ladder repair/));
  type(box(), "Order the wood.");
  fireEvent.click(row(page, /^Twelve crates/));
  expect(box().value).toBe("");
  fireEvent.click(row(page, /^Still open/));
  fireEvent.click(row(page, /^Still open/));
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
  items = [quiet];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(row(page, /^Ladder repair/));
  const before = box();
  type(before, "Order the wood.");
  before.setSelectionRange(3, 8);
  await nextRead();
  expect(box()).toBe(before);
  items = [{ ...quiet, type: "reply", status: "new", text: "The ladder is fixed.", at: now }];
  await nextRead();
  expect(page.getByRole("region", { name: "New replies 1" })).toBeTruthy();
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
it("does not show a thread as quiet for one minute after a reply in it", async () => {
  items = [thread];
  closing([], (url) => url.endsWith("/messages") ? Response.json({ status: "accepted" }) : undefined);
  const page = start();
  const field = await page.findByRole("button", { name: /^Seeds ordered/ });
  vi.useFakeTimers();
  fireEvent.click(field);
  type(box(), "Thanks.");
  // The run did not start yet: the list gives the thread as quiet.
  const later = { ...thread, type: "thread", status: "quiet", text: "Nursery" };
  routes((url) => url.endsWith("/messages") ? Response.json({ status: "accepted" })
    : url === "/api/me/open-loops" ? Response.json({ items: [later, quiet], questionCheck: true }) : undefined);
  press("Enter");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(row(page, /^Still open/).textContent).toContain("1 quiet thread");
  await vi.advanceTimersByTimeAsync(58_000);
  expect(row(page, /^Still open/).textContent).toContain("1 quiet thread");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(row(page, /^Still open/).textContent).toContain("2 quiet threads");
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

it("gives the focus to Back and not to the box at phone width, also on the next item after a reply", async () => {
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
  expect(page.getByRole("dialog", { name: "Question 2?" })).toBeTruthy();
  expect(document.activeElement).toBe(back());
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
it("answers a quiet thread with no handled mark, and as the last of its section opens nothing", async () => {
  items = [main, quiet];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  await answer(page, /^Ladder repair/, "Any news?");
  await gone(page, /^Ladder repair/);
  expect(changes().map(({ url }) => url)).toEqual(["/api/agents/orla/messages"]);
  expect(document.activeElement).toBe(row(page, /^Twelve crates/));
  expect(row(page, /^Twelve crates/).getAttribute("aria-expanded")).toBe("false");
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
  items = [quiet];
  exchanges["i-quiet"] = exchange("The ladder is fixed.", now);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(row(page, /^Ladder repair/));
  items = [{ ...quiet, type: "reply", status: "new", text: "The ladder is fixed.", at: now }];
  await nextRead();
  expect(page.getByRole("dialog", { name: "The ladder is fixed." })).toBeTruthy();
  expect(document.activeElement).toBe(back());
  fireEvent.click(back());
  // It was read in the full-screen item, so it leaves New replies with Back.
  expect(page.queryByRole("region", { name: /New replies/ })).toBeNull();
});

it("hides a thread for one minute from the last of two replies in it", async () => {
  items = [inThread(1), inThread(2)];
  closing([], (url) => url.endsWith("/messages") ? Response.json({ status: "accepted" }) : undefined);
  const page = start();
  const first = await page.findByRole("button", { name: /^Question 1\?/ });
  vi.useFakeTimers();
  fireEvent.click(first);
  type(box(), "Yes.");
  press("Enter");
  await vi.advanceTimersByTimeAsync(30_000);
  type(box(), "Yes too.");
  press("Enter");
  await vi.advanceTimersByTimeAsync(1_000);
  items = [{ ...thread, type: "thread", status: "quiet", text: "Nursery" }, quiet];
  // The focus of the window reads the list at once.
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(45_000);
  expect(row(page, /^Still open/).textContent).toContain("1 quiet thread");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(row(page, /^Still open/).textContent).toContain("2 quiet threads");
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

it("redirects a question to another agent in a new thread that quotes it, and opens the next item", async () => {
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
  expect(document.activeElement).toBe(box());
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Bram"));
  expect(page.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("redirects a room reply and a quiet thread, with the name of the person and the place of each", async () => {
  items = [roomReply, quiet];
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
  fireEvent.click(page.getByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Ladder repair/ }));
  await page.findByText("The ladder waits.");
  pickAgent("Orla", "Bram");
  expect(page.queryByRole("button", { name: "Ask for status" })).toBeNull();
  type(box("Bram"), "Finish it.");
  press("Enter");
  await gone(page, /Ladder repair/);
  expect(changes().map(({ url, body }) => [url, (body as { message?: string }).message ?? body])).toEqual([
    ["/api/agents/orla/threads", "Check this.\n\n> **Robin:** Which crates?\n>\n> **Bram:** Use the large crates.\n\n" +
      `From Bram in Crate sizes: ${origin()}/rooms/orchard?thread=th_1`],
    ["/api/me/open-loops/handled", { id: "i-room", at: roomReply.at, handled: true }],
    ["/api/agents/bram/threads", "Finish it.\n\n> **Orla:** The ladder waits.\n\n" +
      `From Orla in Ladder repair: ${origin()}/chat/orla?thread=th_2`],
    ["/api/me/open-loops/handled", { id: "i-quiet", at: quiet.at, handled: true }],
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

it("asks for the status of a quiet thread in one click, and keeps the row after a failure", async () => {
  items = [quiet];
  let fail = true;
  closing([], (url) => url.endsWith("/messages") && fail ? refused() : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Ladder repair/ }));
  const ask = () => page.getByRole("button", { name: "Ask for status" }) as HTMLButtonElement;
  type(box(), "Wait.");
  expect(ask().disabled).toBe(true);
  type(box(), "");
  fireEvent.click(ask());
  await page.findByText("The agent is offline.");
  expect(box().value).toBe("");
  fail = false;
  fireEvent.click(ask());
  await gone(page, /Ladder repair/);
  expect(changes()).toEqual([0, 1].map(() => ({ method: "POST", url: "/api/agents/orla/messages",
    body: { sessionId: "thread:th_2", message: "Where does this stand?", clientSendId: anyId } })));
  expect(sendId(1)).toBe(sendId(0));
});

it("asks for the status in a room thread with a mention", async () => {
  items = [{ ...roomReply, type: "thread", status: "quiet", text: "Crate sizes" }];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Crate sizes/ }));
  fireEvent.click(page.getByRole("button", { name: "Ask for status" }));
  await gone(page, /Crate sizes/);
  expect(changes()).toEqual([{ method: "POST", url: "/api/rooms/orchard/threads/th_1/messages",
    body: { message: "@bram Where does this stand?", clientSendId: anyId } }]);
});

it("turns New task, the picker and Ask for status off in an impersonated session", async () => {
  items = [quiet];
  multiUser = true;
  impersonating = true;
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Ladder repair/ }));
  await waitFor(() => expect(newTaskButton().disabled).toBe(true));
  expect((picker() as HTMLButtonElement).disabled).toBe(true);
  expect((page.getByRole("button", { name: "Ask for status" }) as HTMLButtonElement).disabled).toBe(true);
  press("n");
  expect(taskBox()).toBeNull();
});

it("asks the agent that a room thread has now, also after a cleared draft", async () => {
  items = [{ ...roomReply, type: "thread", status: "quiet", text: "Crate sizes" }];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Crate sizes/ }));
  type(box("Bram"), "Wait.");
  type(box("Bram"), "");
  items = [{ ...roomReply, type: "thread", status: "quiet", text: "Crate sizes", agent: orla, at: roomReply.at + min }];
  listRead();
  await waitFor(() => expect(box("Orla")).toBeTruthy());
  fireEvent.click(page.getByRole("button", { name: "Ask for status" }));
  await gone(page, /Crate sizes/);
  expect(changes().map(({ body }) => (body as { message: string }).message)).toEqual(["@orla Where does this stand?"]);
});

it("quotes the newest message of a quiet thread that changed while its row is open", async () => {
  items = [quiet];
  exchanges = { "i-quiet": { reply: { text: "The ladder waits.", at: quiet.at } } };
  dispatching();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Ladder repair/ }));
  await page.findByText("The ladder waits.");
  exchanges = { "i-quiet": { reply: { text: "The ladder is done.", at: quiet.at + min } } };
  items = [{ ...quiet, at: quiet.at + min }];
  listRead();
  await page.findByText("The ladder is done.");
  pickAgent("Orla", "Bram");
  type(box("Bram"), "Check it.");
  press("Enter");
  await gone(page, /Ladder repair/);
  expect(threadBody().message).toContain("> **Orla:** The ladder is done.");
  expect(changes().at(-1)).toEqual(handledBody({ id: quiet.id, at: quiet.at + min }, true));
});

it("reads the exchange again for a redirect when the read of a newer one failed", async () => {
  items = [quiet];
  exchanges = { "i-quiet": { reply: { text: "The ladder waits.", at: quiet.at } } };
  dispatching();
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let failRead = false;
  vi.mocked(fetch).mockImplementation((input, init) => failRead && String(input).includes("/exchange?")
    ? Promise.resolve(refused()) : answer(input, init));
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Ladder repair/ }));
  await page.findByText("The ladder waits.");
  failRead = true;
  items = [{ ...quiet, text: "Ladder repair, part two", at: quiet.at + min }];
  listRead();
  await page.findByRole("button", { name: /^Ladder repair, part two/ });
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
  expect(row.textContent).toBe("Which gate do we open?OrlaORC-7 Gate plan2 d");
  expect(page.getByRole("button", { name: /^Which bed/ }).textContent).toBe("Which bed?Orlatracker.example.test2 d");
  expect(page.getByRole("button", { name: /^Which day/ }).textContent).toBe("Which day?Orla2 d");
  expect(page.getByRole("button", { name: /^Which hose/ }).textContent).toBe("Which hose?Orla2 d");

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
const openStill = async (page: ReturnType<typeof start>) =>
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));

it("asks for the status of a posted loop without a chat, in a new thread", async () => {
  items = [postedLoop];
  exchanges = { q_loop: { reply: { text: "No wood yet.", at: now } } };
  dispatching();
  const page = start();
  await openStill(page);
  fireEvent.click(page.getByRole("button", { name: /^The fence/ }));
  await page.findByText("No wood yet.");
  fireEvent.click(page.getByRole("button", { name: "Ask for status" }));
  await gone(page, /The fence/);
  const sent = threadBody(0).clientSendId;
  expect(threadBody(0).message).toBe("Where does this stand?\n\n> **Orla:** No wood yet.\n>\n" +
    `> **Loop:** The fence waits for wood.\n\nSource: ${gateUrl}\nKey: ORC-9`);
  expect(changes().at(-1)).toEqual(handledWith(postedLoop, sent));
});

it("reads an open posted loop again, which can be posted again with the same age", async () => {
  items = [postedLoop];
  exchanges = { q_loop: { reply: { text: "No wood yet.", at: now } } };
  routes();
  const page = start();
  await openStill(page);
  fireEvent.click(page.getByRole("button", { name: /^The fence/ }));
  await page.findByText("No wood yet.");
  exchanges = { q_loop: { reply: { text: "The wood is here.", at: now } } };
  listRead();
  await page.findByText("The wood is here.");
});

it("shows posted loops in Still open with their own word, and counts both kinds", async () => {
  items = [postedLoop, quiet, { ...quiet, id: "i-quiet-2", text: "Paint",
    place: { kind: "thread", thread: { id: "th_3", title: "Paint" } } }];
  routes();
  const page = start();
  const still = await page.findByRole("button", { name: /^Still open/ });
  expect(still.textContent).toBe("Still open31 posted loop, 2 quiet threads");
  fireEvent.click(still);
  expect(page.getByRole("button", { name: /^The fence/ }).textContent).toBe("The fence waits for wood.loopOrla2 d");
});

it.each([
  ["question", { ...posted }],
  ["loop", postedLoop],
])("closes a posted %s and puts it back with Undo", async (_type, item) => {
  items = [item];
  closing();
  const page = start();
  if (item.status === "quiet") await openStill(page);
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
  await waitFor(() => expect(page.queryByRole("button", { name: /^Still open/ })).toBeNull());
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

it("shows quiet memory loops as one line, counts each kind and says when the loop was updated", async () => {
  atMonday();
  items = [
    undated("m_none", { status: "quiet", text: "Van insurance" }),
    loop("m_old", { status: "quiet", text: "Pallet order" }),
    postedLoop, { ...quiet, at: monday - 3 * day },
  ];
  exchanges = { m_old: { reply: { text: "The order waits for a price." } } };
  routes();
  const page = start();
  const still = await page.findByRole("button", { name: /^Still open/ });
  expect(still.textContent).toBe("Still open42 memory loops, 1 posted loop, 1 quiet thread");
  fireEvent.click(still);
  const dated = page.getByRole("button", { name: /^Pallet order/ });
  expect(dated.textContent).toBe("Pallet ordermemoryOrla10 d");
  expect(page.getByRole("button", { name: /^Van insurance/ }).textContent).toBe("Van insurancememoryOrlano date");
  expect(rows(still.closest("section")!).at(-1)).toBe("Van insurancememoryOrlano date");
  fireEvent.click(dated);
  await page.findByText("The order waits for a price.");
  expect(dated.closest("li")!.textContent).toMatch(/From Orla’s memory, last updated 10 days ago.*The order waits/s);
  fireEvent.click(page.getByRole("button", { name: /^Van insurance/ }));
  expect(page.getByText("From Orla’s memory, no date stored")).toBeTruthy();
});

it.each([
  [30_000, "just now"], [60 * min, "1 hour ago"], [5 * 60 * min, "5 hours ago"], [day, "1 day ago"],
])("writes the age of an open memory loop out in words", async (age, words) => {
  atMonday();
  items = [loop("m", { status: "quiet", at: monday - age })];
  routes();
  const page = start();
  await openStill(page);
  fireEvent.click(page.getByRole("button", { name: /^Which pallet/ }));
  expect(page.getByText(`From Orla’s memory, last updated ${words}`)).toBeTruthy();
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
    handledBody(loop("m"), true),
  ]);
});

it("keeps a quiet loop after a reply, and hides it for one minute", async () => {
  items = [loop("m", { status: "quiet", text: "Pallet order" }), quiet];
  exchanges = note;
  closing([], (url) => url.endsWith("/messages") ? Response.json({ status: "accepted" }) : undefined);
  const page = start();
  await openStill(page);
  const field = page.getByRole("button", { name: /^Pallet order/ });
  vi.useFakeTimers();
  fireEvent.click(field);
  type(box(), "Order it.");
  press("Enter");
  await vi.advanceTimersByTimeAsync(1_000);
  // The loop stays open: the list still gives it.
  expect(page.queryByRole("button", { name: /^Pallet order/ })).toBeNull();
  expect(changes()).toEqual([
    mainSend(`Order it.\n\n> **Open loop:** Pallet order\n>\n${quotedNote}\n\n${source("/chat/orla")}`),
  ]);
  await vi.advanceTimersByTimeAsync(58_000);
  expect(page.queryByRole("button", { name: /^Pallet order/ })).toBeNull();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(page.getByRole("button", { name: /^Pallet order/ })).toBeTruthy();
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
  items = [loop("m", { status: "quiet", text: "Pallet order" })];
  exchanges = note;
  dispatching();
  const page = start();
  await openStill(page);
  fireEvent.click(page.getByRole("button", { name: /^Pallet order/ }));
  await page.findByText("Sam did not choose.");
  await waitFor(() => expect(picker().hasAttribute("disabled")).toBe(false));
  await waitFor(() => { fireEvent.click(picker()); within(root).getByRole("menuitemradio", { name: "Bram" }); });
  fireEvent.click(page.getByRole("menuitemradio", { name: "Bram" }));
  expect(page.getByText("Starts a new thread with Bram and quotes this loop.")).toBeTruthy();
  type(box("Bram"), "Take this.");
  press("Enter");
  await gone(page, /Pallet order/);
  expect(threadBody().message).toBe(
    `Take this.\n\n> **Open loop:** Pallet order\n>\n${quotedNote}\n\n${source("/chat/orla")}`);
  expect(threadPosts()[0]!.url).toBe("/api/agents/bram/threads");
  expect(changes().at(-1)).toEqual(handledBody(loop("m"), true));
});

it("asks for the status of a quiet loop in Main and leaves it open", async () => {
  items = [loop("m", { status: "quiet", text: "Pallet order" })];
  exchanges = note;
  closing();
  const page = start();
  await openStill(page);
  fireEvent.click(page.getByRole("button", { name: /^Pallet order/ }));
  fireEvent.click(page.getByRole("button", { name: "Ask for status" }));
  await waitFor(() => expect(status(page).textContent).toBe("Sent to Orla"));
  expect(changes()).toEqual([
    mainSend(`Where does this stand?\n\n> **Open loop:** Pallet order\n>\n${quotedNote}\n\n${source("/chat/orla")}`),
  ]);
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

it("closes from the top bar, opens the next item, shows the list after the last one, and takes it all back with Undo", async () => {
  atPhone();
  items = [main, roomReply];
  closing();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Twelve crates/ }));
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: roomReply.text })).toBeTruthy());
  expect(inFull().getByText("1 of 1")).toBeTruthy();
  expect(document.activeElement).toBe(back());
  // Control Z works from the dialog, the other keys of the list do not.
  press("e");
  press("z", { ctrlKey: true });
  await waitFor(() => expect(page.getByRole("dialog", { name: main.text })).toBeTruthy());
  expect(changes()).toEqual([handledBody(main, true), handledBody(main, false)]);
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: roomReply.text })).toBeTruthy());
  // The message with Undo is inside the dialog, so that it can be used from it.
  expect(inFull().getByRole("button", { name: "Undo" })).toBeTruthy();

  fireEvent.click(inFull().getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: main.text })).toBeTruthy());
  expect(document.activeElement).toBe(back());

  // Close both: the section is empty and the list shows. Undo opens the last closed item again.
  fireEvent.click(inFull().getByRole("button", { name: "Mark handled" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: roomReply.text })).toBeTruthy());
  closing([{ id: "th_1", closed: false, generation: 1 }]);
  fireEvent.click(inFull().getByRole("button", { name: /^(Close thread|Mark handled)$/ }));
  await waitFor(() => expect(fullItem()).toBeNull());
  fireEvent.click(page.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: roomReply.text })).toBeTruthy());
  expect(document.activeElement).toBe(back());
});

it("redirects and asks for status in the full-screen item with the requests of desktop", async () => {
  atPhone();
  items = [quiet, { ...quiet, id: "i-quiet-2", place: { kind: "thread", thread: { id: "th_3", title: "Fence" } }, text: "Fence", at: quiet.at + min }];
  dispatching();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  fireEvent.click(page.getByRole("button", { name: /^Ladder repair/ }));
  fireEvent.click(inFull().getByRole("button", { name: "Ask for status" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: "Fence" })).toBeTruthy());
  expect(document.activeElement).toBe(back());
  expect(changes()).toEqual([{ method: "POST", url: "/api/agents/orla/messages",
    body: { sessionId: "thread:th_2", message: "Where does this stand?", clientSendId: anyId } }]);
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

it("puts its title and New task in the top bar at phone width, and drops the word of a quiet row", async () => {
  atPhone();
  items = [quiet];
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
  const bar = within(root.querySelector<HTMLElement>(".shell-toolbar")!);
  expect(bar.getByRole("heading", { name: "Open loops" })).toBeTruthy();
  expect(page.getAllByRole("button", { name: "New task" })).toHaveLength(1);
  expect(page.getByRole("button", { name: /^Ladder repair/ }).textContent).toBe("Ladder repairOrla49 d");
  fireEvent.click(bar.getByRole("button", { name: "New task" }));
  expect(taskBox()).toBeTruthy();
});

it("keeps the order of loops without a date while I go through them", async () => {
  atPhone();
  items = ["Jars", "Lids", "Labels"].map((text) => ({ id: "i-" + text, type: "loop", status: "quiet", agent: orla,
    place: { kind: "memory", opens: "chat" }, text, href: "/chat/orla" }));
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /^Still open/ }));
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
  fireEvent.click(await within(root).findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(page.getByRole("dialog", { name: main.text })).toBeTruthy());
});

it("is not available without continuous sessions", async () => {
  durable = false;
  routes();
  await saveDurableMode(false);
  const page = start();
  await page.findByRole("heading", { name: "Open loops isn’t available" });
  expect(page.getByRole("link", { name: "Open Settings" }).getAttribute("href")).toBe("/settings/general");
  expect(within(page.getByRole("navigation", { name: "Primary" })).queryByRole("link", { name: "Open loops" })).toBeNull();
});
