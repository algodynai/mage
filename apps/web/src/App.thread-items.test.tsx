// @vitest-environment jsdom
import { toArrangement } from "./test-arrangement";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";
import { seedRestoredDrafts } from "./lib/desktop-update";

let root: HTMLElement;
const pilot = { id: "pilot", name: "Pilot", durable: true };
let agentThreads: object[] = [];
let threadGateways: Record<string, boolean> = {};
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

/** The part of the header that says where the thread is. The sidebar has a row with the same name. */
const header = (page: ReturnType<typeof within>, title: string) =>
  within(page.getByRole("heading", { name: title }).parentElement!);
const pear = thread("th_1", { title: "Pear count" });
const old = thread("th_0", { title: "Old orchard map", closed: true });
const open = (url: string) => {
  history.replaceState({}, "", url);
  dispose = render(() => <App />, root);
  return within(root);
};

it("shows the agent page without tabs, with its threads under a Threads button", async () => {
  agentThreads = [pear, old];
  routes();
  const page = open("/chat/pilot");
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  const menu = within(await page.findByRole("menu", { name: "Threads" }));
  await waitFor(() => expect(menu.getByText("Pear count")).toBeTruthy());
  expect(menu.getByText("In the sidebar")).toBeTruthy();
  expect(menu.getByText("Closed")).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: "New thread" })).toBeTruthy();
  // The gateway deletes only closed threads.
  expect(menu.getByRole("button", { name: "Delete Old orchard map" })).toBeTruthy();
  expect(menu.queryByRole("button", { name: "Delete Pear count" })).toBeNull();
  expect(page.queryByRole("tablist", { name: "Conversation and threads" })).toBeNull();
  fireEvent.click(menu.getByRole("menuitem", { name: /Pear count/ }));
  await waitFor(() => expect(location.search).toBe("?thread=th_1"));
});

it("does not tell a person to close a tab in the Threads menu of a page without threads", async () => {
  routes();
  const page = open("/chat/pilot");
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  const menu = within(await page.findByRole("menu", { name: "Threads" }));
  await menu.findByText("No threads yet");
  expect(menu.queryByText(/Close a tab/)).toBeNull();
});

it("says on a thread page where it is, and goes to the agent from there", async () => {
  agentThreads = [pear];
  routes();
  const page = open("/chat/pilot?thread=th_1");
  await page.findByRole("heading", { name: "Pear count" });
  expect(page.queryByRole("tablist", { name: "Conversation and threads" })).toBeNull();
  const owner = header(page as never, "Pear count").getByRole("link", { name: "Pilot" });
  expect(owner.getAttribute("href")).toBe("/chat/pilot");
  fireEvent.click(owner);
  await waitFor(() => expect(location.search).toBe(""));
});

it("does not mark the header of an agent as working for a run in one of its threads", async () => {
  let working = { main: true, threads: [] as string[] };
  agentThreads = [pear];
  routes((url) => url === "/api/me/agent-activity"
    ? Response.json({ agents: { pilot: { running: true, excerpt: "", unread: false, working } }, threads: [
      { id: "th_1", agentId: "pilot", title: "Pear count", lastActivityAt: now, unread: false, working: !working.main },
    ] }) : undefined);
  const page = open("/chat/pilot");
  await page.findByText("Pilot is working");
  dispose?.();
  working = { main: false, threads: ["th_1"] };
  dispose = render(() => <App />, root);
  await page.findByRole("link", { name: /thread with Pilot.*Working/ });
  // The header is there too: it has the Threads button.
  await page.findByRole("button", { name: "Threads" });
  expect(page.queryByText("Pilot is working")).toBeNull();
});

it("shows a restored draft with the title New thread, and the owner link leaves it", async () => {
  routes();
  // A desktop update keeps unsent text for the reload.
  seedRestoredDrafts({ "chat:pilot:main:draft": "Half a question" });
  const page = open("/chat/pilot");
  await page.findByRole("heading", { name: "New thread" });
  fireEvent.click(header(page as never, "New thread").getByRole("link", { name: "Pilot" }));
  await waitFor(() => expect(page.queryByRole("heading", { name: "New thread" })).toBeNull());
});

it("shows the room and its thread pages without tabs", async () => {
  routes((url) => url === path + "/threads" ? Response.json({ items: [pear, old] }) : undefined);
  const page = open("/rooms/orchard");
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  const menu = within(await page.findByRole("menu", { name: "Threads" }));
  await waitFor(() => expect(menu.getByText("Pear count")).toBeTruthy());
  expect(menu.queryByRole("button", { name: /^Delete/ })).toBeNull();
  expect(page.queryByRole("tablist", { name: "Room and threads" })).toBeNull();
  fireEvent.click(menu.getByRole("menuitem", { name: /Pear count/ }));
  await page.findByRole("heading", { name: "Pear count" });
  expect(page.queryByRole("button", { name: "Back to room" })).toBeNull();
  expect(header(page as never, "Pear count").getByRole("link", { name: "Orchard" }).getAttribute("href")).toBe("/rooms/orchard");
});

it("keeps the tabs of a room of a linked gateway without a thread list", async () => {
  threadGateways = { Old: false };
  routes((url) => {
    const linked = "/api/relay/gateways/Old" + path;
    if (url === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Old" }] });
    if (url === "/api/relay/gateways/Old/api/rooms") return Response.json({ items: [] });
    if (url === linked) return Response.json(room);
    if (url === linked + "/threads") return Response.json({ items: [pear] });
    if (url.startsWith(linked + "/feed?")) return Response.json(feed);
  });
  const page = open("/rooms/Old/orchard");
  await page.findByRole("tablist", { name: "Room and threads" });
  // The bar with its own menu of closed threads stays, and the header has no Threads button beside it.
  fireEvent.click(page.getByRole("button", { name: /Threads/ }));
  expect(await page.findByRole("menu", { name: "Closed threads" })).toBeTruthy();
});
