// @vitest-environment jsdom
// ALG-1245: start and rename threads on the pages of an agent and a room, with tabs off.
import { toArrangement } from "./test-arrangement";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { setImpersonationStatus } from "./components/ImpersonationBanner";
import { resetCapabilitiesForTests } from "./lib/capabilities";

let root: HTMLElement;
let dispose: (() => void) | undefined;
let phone: boolean;
const path = "/api/rooms/orchard";
const pilot = { id: "pilot", name: "Pilot", durable: true };
const room = { id: "orchard", name: "Orchard", role: "owner", ownerUserId: "local",
  owner: { id: "local", name: "You" }, people: [], shares: [], agents: [{ id: "pilot", name: "Pilot" }] };
const feed = { items: [], hasBefore: false, hasAfter: false, live: null, roomRuns: [], roomQueued: [] };
const now = Date.now();
type Thread = { id: string; title: string; [key: string]: unknown };
const thread = (id: string, title: string): Thread => ({
  id, title, preview: "", createdAt: now - 5000, lastActivityAt: now - 1000, closed: false,
  generation: 1, startedBy: { id: "local", name: "You" }, working: false, replyCount: 0, participants: [], workingAgents: [],
});
let agentThreads: Thread[];
let roomThreads: Thread[];
let archived: boolean;
let posted: string[];

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 0;
  onopen?: () => void;
  constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
  send() {}
  close() { this.readyState = 3; }
}

function threadRoutes(url: string, init?: RequestInit) {
  const match = /^\/api\/(agents\/pilot|rooms\/orchard)\/threads(?:\/([^/]+)\/rename)?$/.exec(url);
  if (!match) return;
  const inRoom = match[1]!.startsWith("rooms");
  const rows = inRoom ? roomThreads : agentThreads;
  if (!init?.method || init.method === "GET") return Response.json(inRoom ? { items: rows } : rows);
  posted.push(url);
  if (match[2]) {
    const row = rows.find((entry) => entry.id === match[2])!;
    row.title = (JSON.parse(String(init.body)) as { title: string }).title;
    return Response.json(row);
  }
  const created = thread("new-" + posted.length, "New thread");
  rows.unshift(created);
  return Response.json(created, { status: 201 });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  phone = false;
  archived = false;
  posted = [];
  agentThreads = [thread("th_1", "Pear count")];
  roomThreads = [thread("th_2", "Crate sizes")];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  window.matchMedia = vi.fn((query: string) => ({ matches: phone && query.includes("max-width"), media: query,
    addEventListener() {}, removeEventListener() {} })) as never;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = threadRoutes(url, init);
    if (answer) return answer;
    if (url === "/api/capabilities") return Response.json({ multiUser: false, extensions: {}, agents: [], version: 2 });
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs: false });
    if (url === "/api/me/sidebar-arrangement") return Response.json(toArrangement({ agentIds: [] }));
    if (url === "/api/me/agent-activity") {
      return Response.json({ agents: {}, threadGateways: {}, threads: [
        ...agentThreads.map((entry) => ({ id: entry.id, title: entry.title, agentId: "pilot", lastActivityAt: now, unread: false, working: false })),
        ...roomThreads.map((entry) => ({ id: entry.id, title: entry.title, roomId: "orchard", lastActivityAt: now, unread: false, working: false })),
      ] });
    }
    if (url === "/api/agents") return Response.json([pilot]);
    if (url === "/api/agents/pilot") return Response.json(pilot);
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (url === "/api/rooms") return Response.json({ items: [{ ...room, pinned: false, unread: false, working: false }] });
    if (url === path) return Response.json({ ...room, archived });
    if (url.startsWith(path + "/feed?") || url.startsWith("/api/agents/pilot/feed?")) return Response.json(feed);
    return Response.json([]);
  }));
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  dispose?.();
  document.body.innerHTML = "";
  history.replaceState({}, "", "/");
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

const open = (url: string) => {
  history.replaceState({}, "", url);
  dispose = render(() => <App />, root);
  return within(document.body);
};
const at = () => location.pathname + location.search;
const composer = () => document.activeElement?.getAttribute("role") === "combobox" || document.activeElement?.tagName === "TEXTAREA";
/** The button of the header. The menu of a row has the same name, and it is closed. */
const headerButton = (page: ReturnType<typeof within>) => page.findByRole("button", { name: "New thread" });

describe.each([
  ["an agent", "/chat/pilot", "/api/agents/pilot/threads", "Pilot"],
  ["a room", "/rooms/orchard", path + "/threads", "Orchard"],
])("the page of %s", (_, url, route, name) => {
  it("starts a thread from the header button, after Threads, and focuses the composer", async () => {
    const page = open(url);
    const button = await headerButton(page);
    expect(button.previousElementSibling?.textContent).toContain("Threads");
    fireEvent.click(button);
    await waitFor(() => expect(at()).toBe(url + "?thread=new-1"));
    expect(posted).toEqual([route]);
    await page.findByRole("heading", { name: "New thread" });
    await waitFor(() => expect(composer()).toBe(true));
    await waitFor(() => expect(page.getByRole("link", { name: new RegExp("^New thread, thread (with|in) " + name) }).getAttribute("aria-current")).toBe("page"));
  });

  it("starts a thread from New thread in the Threads menu, not a draft", async () => {
    const page = open(url);
    fireEvent.click(await page.findByRole("button", { name: "Threads" }));
    fireEvent.click(await page.findByRole("menuitem", { name: "New thread" }));
    await waitFor(() => expect(at()).toBe(url + "?thread=new-1"));
    expect(posted).toEqual([route]);
  });

  it("keeps the thread that the sidebar starts while the page is open", async () => {
    const page = open(url);
    await page.findByRole("button", { name: "Threads" });
    fireEvent.click(page.getByLabelText("New", { selector: "summary" }));
    const menu = () => within(page.getByRole("group", { name: "New actions" }));
    fireEvent.click(await waitFor(() => menu().getByRole("button", { name: "New thread" })));
    fireEvent.click(menu().getByRole("button", { name: new RegExp(name + "$") }));
    await waitFor(() => expect(at()).toBe(url + "?thread=new-1"));
    await page.findByRole("heading", { name: "New thread" });
    await new Promise((done) => setTimeout(done, 50));
    expect(at()).toBe(url + "?thread=new-1");
  });

  it("shows a new name from the sidebar in the header without a reload", async () => {
    const id = url === "/chat/pilot" ? "th_1" : "th_2";
    const title = url === "/chat/pilot" ? "Pear count" : "Crate sizes";
    const page = open(url + "?thread=" + id);
    await page.findByRole("heading", { name: title });
    fireEvent.click(await waitFor(() => page.getByLabelText(title + " menu")));
    fireEvent.click(await page.findByRole("button", { name: "Rename" }));
    const field = await page.findByRole("textbox", { name: "Thread name" });
    fireEvent.input(field, { target: { value: "Plum count" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await page.findByRole("heading", { name: "Plum count" });
  });
});

it("has no header button on the page of an archived room", async () => {
  archived = true;
  const page = open("/rooms/orchard");
  await page.findByRole("button", { name: "Threads" });
  await waitFor(() => expect(page.queryByRole("button", { name: "New thread" })).toBeNull());
});

it("does not focus the composer on a phone", async () => {
  phone = true;
  const page = open("/chat/pilot");
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  fireEvent.click(await page.findByRole("menuitem", { name: "New thread" }));
  await waitFor(() => expect(at()).toBe("/chat/pilot?thread=new-1"));
  await page.findByRole("heading", { name: "New thread" });
  await new Promise((done) => setTimeout(done, 50));
  expect(composer()).toBe(false);
});

it("keeps the New menu of the sidebar open on a click in the search field", async () => {
  const names = ["Apple", "Berry", "Cherry", "Damson", "Elder", "Fig"];
  const base = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => String(input) === "/api/rooms"
    ? Response.json({ items: [room, ...names.map((name) => ({ ...room, id: name, name }))].map((row) => ({ ...row, pinned: false, unread: false, working: false })) }) : base(input, init)));
  const page = open("/chat/pilot");
  await waitFor(() => expect([...document.querySelectorAll(".durable-agent-name")].map((row) => row.textContent)).toContain("Damson"));
  fireEvent.click(page.getByLabelText("New", { selector: "summary" }));
  const menu = () => within(page.getByRole("group", { name: "New actions" }));
  fireEvent.click(await waitFor(() => menu().getByRole("button", { name: "New thread" })));
  const search = menu().getByRole("searchbox", { name: "Find an agent or room" });
  fireEvent.mouseDown(search);
  fireEvent.click(search);
  fireEvent.input(search, { target: { value: "dam" } });
  expect(menu().getByRole("button", { name: /Damson$/ })).toBeTruthy();
  expect(menu().queryByRole("button", { name: /Apple$/ })).toBeNull();
});

it.each([["an agent", "/chat/pilot"], ["a room", "/rooms/orchard"]])(
  "shows no New thread on the page of %s while an admin views the app as another person", async (_, url) => {
    const page = open(url);
    await page.findByRole("button", { name: "Threads" });
    setImpersonationStatus({ active: true, target: { id: "u1", name: "Ada", email: "ada@e2e.test" } } as never);
    fireEvent.click(page.getByRole("button", { name: "Threads" }));
    await page.findByRole("menu", { name: "Threads" });
    expect(page.queryByRole("menuitem", { name: "New thread" })).toBeNull();
    expect(page.queryByRole("button", { name: "New thread" })).toBeNull();
    setImpersonationStatus(null);
  });
