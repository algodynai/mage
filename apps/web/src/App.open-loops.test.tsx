// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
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

type Call = { url: string; body: unknown };
let items: unknown[];
let listStatus: number;
let writes: Call[];
let durable: boolean;
let impersonating: boolean;
let multiUser: boolean;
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
    if (url === "/api/me/agent-activity") return Response.json({ agents: {} });
    if (url === "/api/impersonation/status") return Response.json(impersonating
      ? { active: true, target: { id: "u2", name: "Robin" } } : { active: false });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (url === "/api/rooms") return Response.json({ items: [] });
    if (url === "/api/me/open-loops") return listStatus === 200 ? Response.json({ items }) : Response.json({ error: "no" }, { status: listStatus });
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
  vi.stubGlobal("WebSocket", class { static OPEN = 1; static CONNECTING = 0; readyState = 0; send() {} close() {} });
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
});

const rows = (section: HTMLElement) => within(section).getAllByRole("button").map((button) => button.textContent);

it("lists the new replies, the working agents and the quiet threads, from a rail entry above Chats", async () => {
  routes();
  const page = start();
  await page.findByText("2 new replies.");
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
  expect(page.getByRole("button", { name: /Ladder repair/ }).textContent).toBe("Ladder repairthreadOrla49 d");
});

it("says that nothing is new, and names each working agent once", async () => {
  items = [run, { ...run, id: "i-run-2" }, { ...run, id: "i-run-3", agent: orla }];
  routes();
  const page = start();
  await page.findByText("No new replies.");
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
  await page.findByText("2 new replies.");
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
  const row = await page.findByRole("button", { name: /Twelve crates/ });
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
  expect(document.activeElement).toBe(row);

  fireEvent.click(row);
  await page.findByText("1 new reply.");
  expect(page.queryByRole("button", { name: /Twelve crates/ })).toBeNull();
  expect(document.activeElement).toBe(page.getByRole("button", { name: /Use the small crates/ }));
});

it("marks a room thread when another row opens, and shows the thread as quiet", async () => {
  exchanges["i-room"] = exchange("Use the large crates.", roomReply.at, 7);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /Use the large crates/ }));
  await waitFor(() => expect(writes).toContainEqual({ url: "/api/rooms/orchard/threads/th_1/read", body: { seq: 7 } }));
  expect(page.getByRole("link", { name: "Open thread" }).getAttribute("href")).toBe("/rooms/orchard?thread=th_1");
  items = [main, run, quiet, { ...roomReply, type: "thread", status: "quiet", text: "Crate sizes" }];
  listRead();
  fireEvent.click(page.getByRole("button", { name: /Twelve crates/ }));
  await page.findByText("1 new reply.");
  await waitFor(() => expect(page.getByRole("button", { name: /Still open/ }).textContent).toContain("2 quiet threads"));
  expect(writes.filter((call) => call.url.startsWith("/api/rooms/orchard"))).toHaveLength(1);
});

it("loads and marks a newer reply that lands in the open row", async () => {
  exchanges["i-main"] = exchange("Twelve crates.", main.at);
  routes();
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /Twelve crates/ }));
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
  fireEvent.click(await page.findByRole("button", { name: /Twelve crates/ }));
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
  const row = await page.findByRole("button", { name: /Twelve crates/ });
  fireEvent.click(row);
  await page.findByText("Twelve crates, all dry.");
  fireEvent.click(row);
  expect(page.getByText("2 new replies.")).toBeTruthy();
  expect(writes).toEqual([]);
});

it.each([["fails", 500], ["answers that there is none", 200]])("in a multi-user gateway, marks only after the impersonation check %s", async (_name, status) => {
  multiUser = true;
  exchanges["i-main"] = exchange("Twelve crates, all dry.", main.at);
  routes((url) => url === "/api/impersonation/status" ? Response.json({ active: false }, { status }) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /Twelve crates/ }));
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
  const row = await page.findByRole("button", { name: /Twelve crates/ });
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
  fireEvent.click(await page.findByRole("button", { name: /Ladder repair/ }));
  await page.findByText("The ladder is fixed.");
  fireEvent.click(still);
  fireEvent.click(still);
  expect(page.getByRole("button", { name: /Ladder repair/ }).getAttribute("aria-expanded")).toBe("false");
});

it("turns the sidebar mark off for the newest reply of an agent", async () => {
  // The reply started before it finished: the agent mark uses the start time.
  exchanges["i-main"] = exchange("Twelve crates.", main.at);
  routes((url) => url === "/api/me/agent-activity" ? Response.json({ agents: { orla: {
    running: false, excerpt: "Twelve crates.", unread: true, lastResponseAt: main.at - 5000, lastResponseThread: null,
    replies: { main: main.at, threads: {} }, replyStarts: { main: main.at - 5000, threads: {} },
  } } }) : undefined);
  const page = start();
  fireEvent.click(await page.findByRole("button", { name: /Twelve crates/ }));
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
  fireEvent.click(await page.findByRole("button", { name: /Twelve crates/ }));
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
  expect(page.getByText("2 new replies.")).toBeTruthy();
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
