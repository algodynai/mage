// @vitest-environment jsdom
// ALG-1245: start and rename threads on the pages of an agent and a room, with tabs off.
import { toArrangement } from "./test-arrangement";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { setImpersonationStatus } from "./components/ImpersonationBanner";
import { resetCapabilitiesForTests } from "./lib/capabilities";
import { resetSidebarArrangementForTests } from "./lib/sidebar-arrangement";
import { clearCached } from "./api/cache";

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
let failCreate: boolean;
let failMessage: boolean;
let stored: ReturnType<typeof toArrangement>;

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
  if (failCreate) return Response.json({ error: "The agent is not ready." }, { status: 500 });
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
  failCreate = false;
  failMessage = false;
  stored = toArrangement({ agentIds: [] });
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
    if (init?.method === "POST" && url.endsWith("/messages")) {
      posted.push(url);
      if (failMessage) return Response.json({ error: "The message was not sent." }, { status: 500 });
      return Response.json({ status: "accepted", id: "m1", seq: 1 });
    }
    if (url === "/api/capabilities") return Response.json({ multiUser: false, extensions: {}, agents: [], version: 2 });
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs: false });
    if (url === "/api/me/sidebar-arrangement") {
      if (init?.method === "PUT") stored = JSON.parse(String(init.body));
      return Response.json(stored);
    }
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
  resetSidebarArrangementForTests();
  clearCached();
  vi.unstubAllGlobals();
});

const open = (url: string) => {
  history.replaceState({}, "", url);
  dispose = render(() => <App />, root);
  return within(document.body);
};
const at = () => location.pathname + location.search;
const composer = () => document.activeElement?.getAttribute("role") === "combobox" || document.activeElement?.tagName === "TEXTAREA";
const field = () => document.querySelector("textarea.input") as HTMLTextAreaElement;
function write(text: string) {
  fireEvent.input(field(), { target: { value: text } });
}
function send(text: string) {
  write(text);
  fireEvent.keyDown(field(), { key: "Enter" });
}
/** The draft of the header button, ready for text. */
async function draft(page: ReturnType<typeof within>) {
  fireEvent.click(await headerButton(page));
  await page.findByRole("heading", { name: "New thread" });
  await waitFor(() => expect(composer()).toBe(true));
}
/** The button of the header. The menu of a row has the same name, and it is closed. */
const headerButton = (page: ReturnType<typeof within>) => page.findByRole("button", { name: "New thread" });

describe.each([
  ["an agent", "/chat/pilot", "/api/agents/pilot/threads", "Pilot"],
  ["a room", "/rooms/orchard", path + "/threads", "Orchard"],
])("the page of %s", (_, url, route, name) => {
  it("opens a draft from the header button, after Threads, and focuses the composer", async () => {
    const page = open(url);
    const button = await headerButton(page);
    expect(button.previousElementSibling?.textContent).toContain("Threads");
    fireEvent.click(button);
    await page.findByRole("heading", { name: "New thread" });
    await waitFor(() => expect(composer()).toBe(true));
    expect(at()).toBe(url);
    expect(posted).toEqual([]);
  });

  it("opens a draft from New thread in the Threads menu, with the focus in the composer", async () => {
    const page = open(url);
    fireEvent.click(await page.findByRole("button", { name: "Threads" }));
    fireEvent.click(await page.findByRole("menuitem", { name: "New thread" }));
    await page.findByRole("heading", { name: "New thread" });
    await waitFor(() => expect(composer()).toBe(true));
    await new Promise((done) => setTimeout(done, 50));
    expect(composer()).toBe(true);
    expect(posted).toEqual([]);
  });

  const row = (page: ReturnType<typeof within>) => page.queryByRole("link", { name: new RegExp("^New thread, thread (with|in) " + name) });
  const message = url === "/chat/pilot" ? "/api/agents/pilot/messages" : path + "/threads/new-1/messages";

  it("creates one thread with the first message, opens it and shows its row", async () => {
    const page = open(url);
    await draft(page);
    expect(row(page)).toBeNull();
    send("Count the pears");
    await waitFor(() => expect(at()).toBe(url + "?thread=new-1"));
    await waitFor(() => expect(posted).toEqual([route, message]));
    await waitFor(() => expect(row(page)?.getAttribute("aria-current")).toBe("page"));
    await waitFor(() => expect(field().value).toBe(""));
  });

  it("keeps the text and shows the error when the create fails", async () => {
    failCreate = true;
    const page = open(url);
    await draft(page);
    send("Count the pears");
    await waitFor(() => expect(document.body.textContent).toContain("The agent is not ready."));
    expect(field().value).toBe("Count the pears");
    expect(at()).toBe(url);
    expect(row(page)).toBeNull();
    expect(posted).toEqual([route]);
  });

  it("keeps the text when the message fails, and sends it to the same thread the next time", async () => {
    failMessage = true;
    const page = open(url);
    await draft(page);
    send("Count the pears");
    await waitFor(() => expect(posted).toEqual([route, message]));
    await waitFor(() => expect(row(page)).not.toBeNull());
    // A room shows the message of the gateway, and an agent says that the send failed.
    await waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/not sent|not send|failed/i));
    expect(field().value).toBe("Count the pears");
    failMessage = false;
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(posted).toEqual([route, message, message]));
  });

  const fromSidebar = async (page: ReturnType<typeof within>) => {
    fireEvent.click(page.getByLabelText("New", { selector: "summary" }));
    const menu = () => within(page.getByRole("group", { name: "New actions" }));
    fireEvent.click(await waitFor(() => menu().getByRole("button", { name: "New thread" })));
    fireEvent.click(menu().getByRole("button", { name: new RegExp(name + "$") }));
    await page.findByRole("heading", { name: "New thread" });
    await waitFor(() => expect(composer()).toBe(true));
  };
  const thread = url === "/chat/pilot" ? { id: "th_1", title: "Pear count" } : { id: "th_2", title: "Crate sizes" };
  const noDraft = () => waitFor(() => expect(document.querySelector(".thread-crumb-title")).toBeNull());
  const ownerRow = () => [...document.querySelectorAll(".durable-agent-name")]
    .find((entry) => entry.textContent === name)!.closest("a")!;

  it("opens a draft from the sidebar while the page is open, with no new history entry", async () => {
    const page = open(url);
    await page.findByRole("button", { name: "Threads" });
    await waitFor(() => expect(ownerRow()).toBeTruthy());
    const entries = history.length;
    await fromSidebar(page);
    await new Promise((done) => setTimeout(done, 50));
    expect(at()).toBe(url);
    expect(history.length).toBe(entries);
    expect((history.state as { newThread?: unknown } | null)?.newThread).toBeUndefined();
    expect(posted).toEqual([]);
  });

  it("opens a draft from the sidebar on a thread of the same page", async () => {
    const page = open(url + "?thread=" + thread.id);
    await page.findByRole("heading", { name: thread.title });
    await fromSidebar(page);
    await waitFor(() => expect(at()).toBe(url));
    await new Promise((done) => setTimeout(done, 50));
    expect(at()).toBe(url);
    expect(page.getByRole("heading", { name: "New thread" })).toBeTruthy();
    expect(posted).toEqual([]);
  });

  it.each([
    ["its row in the sidebar", () => ownerRow()],
    ["its name in the header", () => document.querySelector(".thread-crumb-owner")!],
  ])("leaves the draft on a click on %s, and New thread brings the text back", async (_, target) => {
    const page = open(url);
    await draft(page);
    write("Count the pears");
    await waitFor(() => expect(ownerRow()).toBeTruthy());
    fireEvent.click(target(), { button: 0 });
    await noDraft();
    expect(field().value).toBe("");
    await fromSidebar(page);
    expect(field().value).toBe("Count the pears");
    expect(posted).toEqual([]);
  });

  it("keeps the text through a thread of the same page", async () => {
    const page = open(url);
    await draft(page);
    write("Count the pears");
    fireEvent.click(page.getByRole("link", { name: new RegExp("^" + thread.title) }));
    await page.findByRole("heading", { name: thread.title });
    await fromSidebar(page);
    expect(field().value).toBe("Count the pears");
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

describe("Add on a group page", () => {
  const places = () => stored.groups[0]?.items;
  const addPilot = async (page: ReturnType<typeof within>) => {
    fireEvent.click(await page.findByRole("button", { name: "Add" }));
    const menu = () => within(page.getByRole("group", { name: "Add to group" }));
    fireEvent.click(await waitFor(() => menu().getByRole("button", { name: "New thread" })));
    fireEvent.click(await waitFor(() => menu().getByRole("button", { name: "Pilot" })));
    await page.findByRole("heading", { name: "New thread" });
    await waitFor(() => expect(composer()).toBe(true));
  };
  beforeEach(() => {
    stored = { items: ["group/g", "agent/pilot"], pinned: [], groups: [{ id: "g", name: "Launch", items: ["room//orchard"] }] };
  });

  it("puts the thread first in the group at the first send, and not before", async () => {
    const page = open("/groups/g");
    await addPilot(page);
    await waitFor(() => expect(at()).toBe("/chat/pilot"));
    expect(posted).toEqual([]);
    expect(places()).toEqual(["room//orchard"]);
    send("Count the pears");
    await waitFor(() => expect(places()).toEqual(["thread//agent/pilot/new-1", "room//orchard"]));
    expect(posted[0]).toBe("/api/agents/pilot/threads");
  });

  it("drops the group when a later start of the same draft has none", async () => {
    const page = open("/groups/g");
    await addPilot(page);
    write("Count the pears");
    fireEvent.click(await waitFor(() => page.getByLabelText("Pilot menu")));
    fireEvent.click(await page.findByRole("button", { name: "New thread" }));
    await waitFor(() => expect(composer()).toBe(true));
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(posted).toEqual(["/api/agents/pilot/threads", "/api/agents/pilot/messages"]));
    await new Promise((done) => setTimeout(done, 50));
    expect(places()).toEqual(["room//orchard"]);
  });
});

it("drafts and sends to an agent of a linked gateway", async () => {
  const base = globalThis.fetch;
  const scout = { id: "scout@Studio", name: "Scout", gateway: "Studio", durable: true };
  const made: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/agents") return Response.json([scout]);
    if (url === "/api/agents/scout%40Studio") return Response.json(scout);
    if (url === "/api/me/agent-activity") return Response.json({ agents: {}, threads: [], threadGateways: { Studio: true } });
    if (url.startsWith("/api/agents/scout%40Studio/") && init?.method === "POST") {
      made.push(url);
      return url.endsWith("/threads") ? Response.json(thread("new-1", "New thread"), { status: 201 }) : Response.json({ status: "accepted" });
    }
    return base(input, init);
  }));
  const page = open("/chat/scout%40Studio");
  await draft(page);
  expect(made).toEqual([]);
  send("Count the pears");
  await waitFor(() => expect(made).toEqual(["/api/agents/scout%40Studio/threads", "/api/agents/scout%40Studio/messages"]));
  await waitFor(() => expect(at()).toBe("/chat/scout%40Studio?thread=new-1"));
});

it("opens the draft of a start from the sidebar after a pending delete of a thread ends", async () => {
  agentThreads.push({ ...thread("th_9", "Old plums"), closed: true });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const base = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "DELETE") return base(input, init);
    await held;
    agentThreads = agentThreads.filter((entry) => entry.id !== "th_9");
    return Response.json({ ok: true });
  }));
  const page = open("/chat/pilot");
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  fireEvent.click(await page.findByRole("button", { name: "Delete Old plums" }));
  fireEvent.click(await page.findByRole("button", { name: "Delete" }));
  // The header button cannot open a draft now, so it says so.
  const button = () => document.querySelector<HTMLButtonElement>(".thread-header-new")!;
  await waitFor(() => expect(button().disabled).toBe(true));
  fireEvent.click(page.getByLabelText("New", { selector: "summary" }));
  const menu = () => within(page.getByRole("group", { name: "New actions" }));
  fireEvent.click(await waitFor(() => menu().getByRole("button", { name: "New thread" })));
  fireEvent.click(menu().getByRole("button", { name: /Pilot$/ }));
  await new Promise((done) => setTimeout(done, 50));
  release();
  await page.findByRole("heading", { name: "New thread" });
  expect(posted).toEqual([]);
});

it.each([
  ["a room from the page of an agent", "/chat/pilot", "Orchard", "/rooms/orchard"],
  ["an agent from the page of a room", "/rooms/orchard", "Pilot", "/chat/pilot"],
])("focuses the composer of a draft of %s, from the menu of its row", async (_, from, name, to) => {
  const page = open(from);
  await page.findByRole("button", { name: "Threads" });
  fireEvent.click(await waitFor(() => page.getByLabelText(name + " menu")));
  // The action of the open row menu, not the button of the header.
  fireEvent.click(await waitFor(() => {
    const action = page.getAllByRole("button", { name: "New thread" }).find((entry) => !entry.classList.contains("thread-header-new"));
    expect(action).toBeTruthy();
    return action!;
  }));
  await waitFor(() => expect(at()).toBe(to));
  await page.findByRole("heading", { name: "New thread" });
  await waitFor(() => expect(composer()).toBe(true));
});

it("does not focus the composer on a phone", async () => {
  phone = true;
  const page = open("/chat/pilot");
  fireEvent.click(await page.findByRole("button", { name: "Threads" }));
  fireEvent.click(await page.findByRole("menuitem", { name: "New thread" }));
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
