// @vitest-environment jsdom
import { toArrangement } from "./test-arrangement";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

// A signed-in user, for the case with a multi-user gateway.
vi.mock("./auth/client", async (original) => ({
  ...await original<typeof import("./auth/client")>(),
  useSession: () => () => ({ isPending: false, data: { user: { id: "local", name: "You", approved: true } } }),
}));

let root: HTMLElement;
const pilot = { id: "pilot", name: "Pilot", durable: true };
let agentThreads: object[] = [];
const threadGateways: Record<string, boolean> = {};
let dispose: (() => void) | undefined;
const path = "/api/rooms/orchard";
const room = { id: "orchard", name: "Orchard", role: "owner", ownerUserId: "local",
  owner: { id: "local", name: "You" }, people: [], shares: [], agents: [{ id: "pilot", name: "Pilot" }] };
const feed = { items: [], hasBefore: false, hasAfter: false, live: null, roomRuns: [], roomQueued: [] };
const now = Date.now();
const thread = (id: string, patch: object = {}) => ({
  id, title: "Pear count " + id, preview: "Twelve crates", createdAt: now - 5000, lastActivityAt: now - 1000, closed: false,
  generation: 1, startedBy: { id: "local", name: "You" }, working: false, replyCount: 0, participants: [], workingAgents: [], ...patch,
});

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static sockets: Socket[] = [];
  readyState = 0;
  requests: unknown[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() {
    Socket.sockets.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send(data: string) { this.requests.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  frame(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

function routes(handler?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const custom = handler?.(url, init);
    if (custom) return custom;
    if (url === "/api/capabilities") return Response.json({ multiUser: false, extensions: {}, agents: [], version: 2 });
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs: false });
    if (url === "/api/me/sidebar-arrangement") return Response.json(toArrangement({ agentIds: [] }));
    if (url === "/api/me/agent-activity") return Response.json({ agents: {}, threads: [], threadGateways });
    if (url === "/api/agents") return Response.json([pilot]);
    if (url === "/api/agents/pilot") return Response.json(pilot);
    if (url === "/api/agents/pilot/threads") return Response.json(agentThreads);
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (url === "/api/rooms") return Response.json({ items: [{ ...room, pinned: false, unread: false, working: false }] });
    if (url === path) return Response.json(room);
    if (url === path + "/threads") return Response.json({ items: [] });
    if (url.startsWith(path + "/feed?") || url.startsWith("/api/agents/pilot/feed?")) return Response.json(feed);
    return Response.json([]);
  }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Socket.sockets = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  agentThreads = [];
  history.replaceState({}, "", "/rooms/orchard");
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  vi.useRealTimers();
  dispose?.();
  root.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

const open = (url: string) => {
  history.replaceState({}, "", url);
  dispose = render(() => <App />, root);
  return within(root);
};

let lists: { agent: ReturnType<typeof thread>[]; room: ReturnType<typeof thread>[] };

/** A gateway with one thread of the agent and one of the room, which can close and reopen them. */
function gateway(handler?: (url: string, init?: RequestInit) => Response | undefined) {
  lists = { agent: [thread("th_1", { title: "Pear count" }), thread("th_0", { title: "Old orchard map", closed: true })],
    room: [thread("th_2", { title: "Plum count" })] };
  routes((url, init) => {
    const custom = handler?.(url, init);
    if (custom) return custom;
    if (url.startsWith("/api/rooms/orchard/threads/") && url.includes("/feed?")) return Response.json(feed);
    if (url === "/api/top-extensions") return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (url === "/api/me/agent-activity") {
      return Response.json({ agents: {}, threadGateways, threads: [
        ...lists.agent.filter((row) => !row.closed).map((row) => ({ ...row, agentId: "pilot" })),
        ...lists.room.filter((row) => !row.closed).map((row) => ({ ...row, roomId: "orchard" })),
      ] });
    }
    const match = /^\/api\/(agents\/pilot|rooms\/orchard)\/threads(?:\/([^/]+)\/(close|reopen))?$/.exec(url);
    if (!match) return;
    const inRoom = match[1] === "rooms/orchard";
    const list = inRoom ? lists.room : lists.agent;
    if (!match[2]) return Response.json(inRoom ? { items: list } : list);
    const row = list.find((entry) => entry.id === match[2])!;
    row.closed = match[3] === "close";
    return Response.json(row);
  });
}

const undo = () => [...document.querySelectorAll("button")].find((entry) => entry.textContent === "Undo")!;
const closeButton = (page: ReturnType<typeof within>) =>
  page.findByRole("button", { name: "Close thread" }) as Promise<HTMLElement>;
const message = () => document.querySelector('[data-testid="toast-notice"]')?.textContent ?? "";

for (const [kind, base, id, title, owner] of [
  ["an agent", "/chat/pilot", "th_1", "Pear count", "Pilot"],
  ["a room", "/rooms/orchard", "th_2", "Plum count", "Orchard"],
] as const) {
  it(`closes the open thread of ${kind} from its header, shows ${owner}, and Undo opens it again`, async () => {
    gateway();
    history.replaceState({}, "", base);
    history.pushState({}, "", `${base}?thread=${id}`);
    dispose = render(() => <App />, root);
    const page = within(root);
    fireEvent.click(await closeButton(page as never));
    await waitFor(() => expect(location.search).toBe(""));
    await waitFor(() => expect(message()).toBe(`Closed “${title}”Undo`));
    expect(location.pathname).toBe(base);
    await waitFor(() => expect(document.activeElement).toBe(page.getByRole("button", { name: "Threads" })));
    expect(page.queryByRole("button", { name: "Close thread" })).toBeNull();
    history.back();
    await new Promise((done) => setTimeout(done, 100));
    expect(location.search).toBe("");
    undo().click();
    await waitFor(() => expect(location.search).toBe(`?thread=${id}`));
    await page.findByRole("heading", { name: title });
    await new Promise((done) => setTimeout(done, 400));
    expect(location.search).toBe(`?thread=${id}`);
    expect(document.body.textContent).not.toContain("That thread was closed");
  });
}

it("offers Delete only on closed threads of an agent", async () => {
  gateway();
  const page = open("/chat/pilot");
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  const menu = within(await page.findByRole("menu", { name: "Threads" }));
  await waitFor(() => expect(menu.getByRole("button", { name: "Delete Old orchard map" })).toBeTruthy());
  expect(menu.queryByRole("button", { name: "Delete Pear count" })).toBeNull();
  fireEvent.keyDown(menu.getByRole("menuitem", { name: /Pear count/ }), { key: "Delete" });
  expect(menu.queryByText("Delete for good?")).toBeNull();
  fireEvent.keyDown(menu.getByRole("menuitem", { name: /Old orchard map/ }), { key: "Backspace" });
  expect(menu.getByText("Delete for good?")).toBeTruthy();
});

it("has no Close thread while an admin views the app as another person", async () => {
  gateway((url) => {
    if (url === "/api/capabilities") {
      return Response.json({ multiUser: true, extensions: {}, agents: [], version: 2,
        user: { id: "local", name: "You", email: "you@example.test", role: "admin", approved: true } });
    }
    if (url.startsWith("/api/auth/get-session")) {
      return Response.json({ session: { id: "s1" }, user: { id: "local", approved: true } });
    }
    if (url === "/api/impersonation/status") {
      return Response.json({ active: true, admin: { id: "local" }, target: { id: "kim", name: "Kim", email: null } });
    }
  });
  const page = open("/chat/pilot?thread=th_1");
  await page.findByRole("heading", { name: "Pear count" }, { timeout: 5000 });
  fireEvent.click(await waitFor(() => document.querySelector<HTMLElement>('[aria-label="Pear count menu"]')!));
  const menu = within(await within(document.body).findByRole("group", { name: "Pear count menu actions" }));
  expect(menu.getByRole("button", { name: "Pin" })).toBeTruthy();
  expect(within(document.body).queryByRole("button", { name: "Close thread" })).toBeNull();
});

it("says nothing about the open room thread when another thread of the room closes while its close runs", async () => {
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  gateway();
  lists.room.push(thread("th_3", { title: "Quince count" }));
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await answer(input, init);
    // The gateway closed the thread, and its answer is slow.
    if (String(input) === path + "/threads/th_2/close") await held;
    return response;
  }));
  const page = open("/rooms/orchard?thread=th_2");
  const button = await closeButton(page as never);
  const entries = history.length;
  fireEvent.click(button);
  fireEvent.click(await waitFor(() => document.querySelector<HTMLElement>('[aria-label="Quince count menu"]')!));
  const menu = await within(document.body).findByRole("group", { name: "Quince count menu actions" });
  fireEvent.click(within(menu).getByRole("button", { name: "Close thread" }));
  await waitFor(() => expect(message()).toBe("Closed “Quince count”Undo"));
  window.dispatchEvent(new Event("room-activity"));
  await new Promise((done) => setTimeout(done, 500));
  release();
  await waitFor(() => expect(message()).toBe("Closed “Plum count”Undo"));
  // The page leaves the thread for the close that the person asked, in place, so that Back does not return to it.
  expect(location.search).toBe("");
  expect(history.length).toBe(entries);
});

it("says again that a room thread was closed, when another member closes it after it was reopened", async () => {
  gateway();
  const page = open("/rooms/orchard?thread=th_2");
  fireEvent.click(await closeButton(page as never));
  await waitFor(() => expect(message()).toBe("Closed “Plum count”Undo"));
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  fireEvent.click(await page.findByRole("menuitem", { name: /Plum count/ }));
  await page.findByRole("heading", { name: "Plum count" });
  lists.room[0]!.closed = true;
  window.dispatchEvent(new Event("room-activity"));
  await page.findByText("That thread was closed. Find it under Threads.");
  await waitFor(() => expect(location.search).toBe(""));
});
