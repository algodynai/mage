// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { saveDurableMode } from "../../api/durable-mode";
import { clearCached, peekCached, putCached } from "../../api/cache";
import { threadListKey } from "../../api/agents";
import { startAgentActivity } from "../../lib/agent-activity";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetSidebarArrangementForTests } from "../../lib/sidebar-arrangement";
import { screenConversation } from "../../lib/unread";
import type { Arrangement } from "../../lib/arrangement";
import { DurableAgentList, type SidebarMenuProps } from "../DurableAgentList";
import { ToastHost } from "../../lib/toast";
import { closeThreadWithUndo } from "../chat/thread-actions";
import { createSignal, Show } from "solid-js";

function Menu(props: SidebarMenuProps) {
  const [open, setOpen] = createSignal(false);
  props.openWith?.(() => setOpen(true));
  return (
    <div>
      <button type="button" aria-label={props.label} onClick={() => setOpen(!open())}>{props.trigger}</button>
      <Show when={open()}>
        <div role="group" aria-label={props.label + " actions"} onClick={() => setOpen(false)}>{props.children}</div>
      </Show>
    </div>
  );
}

const at = Date.now() - 3 * 3_600_000;
const agents = [{ id: "connie", name: "Connie", role: "Writer" }, { id: "scout@Studio", name: "Scout", gateway: "Studio" },
  { id: "elder@Old", name: "Elder", gateway: "Old" }];
const website = { id: "website", name: "website", role: "owner", ownerUserId: "local", pinned: false, unread: false, working: false, roomWorking: false };
const thread = (id: string, title: string, patch: object) => ({ id, title, lastActivityAt: at, unread: false, working: false, ...patch });
const copy = thread("t1", "Homepage copy", { agentId: "connie", excerpt: "Draft is ready" });
const pricing = thread("t2", "Pricing table", { roomId: "website" });
const probe = thread("t3", "Probe logs", { agentId: "scout@Studio", gateway: "Studio", excerpt: "Sent run.log" });
const connieThreadKey = "thread//agent/connie/t1";
const roomThreadKey = "thread//room/website/t2";

let threads: object[];
let activity: Record<string, object>;
let threadGateways: Record<string, boolean>;
let roomRow: object;
let stored: Arrangement;
let writes: Arrangement[];
let dispose: (() => void) | undefined;
let feed: ReturnType<typeof startAgentActivity> | undefined;

type Row = { id: string; generation: number; closed: boolean; title: string; working?: boolean; workingAgents?: { id: string; name: string }[] };
/** The thread lists of the gateway, by the path of their owner. */
let lists: Record<string, Row[]>;
let posted: { url: string; body: unknown }[];
let refusal: { status: number; error: string; change?: Partial<Row> } | undefined;
/** The gateway deletes an agent thread that never got a message when it closes. */
let unused: string[];
const listRow = (id: string, title: string): Row => ({ id, title, generation: 4, closed: false, working: false, workingAgents: [] });

function threadRoutes(url: string, init?: RequestInit) {
  const match = /^(.*)\/threads(?:\/([^/]+)\/(close|reopen))?$/.exec(url);
  const list = match && lists[match[1]!];
  if (!match || !list) return;
  const [, base, id, verb] = match;
  const room = base!.includes("/rooms/");
  if (!verb) return Response.json(room ? { items: list } : list);
  posted.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
  const row = list.find((entry) => entry.id === id)!;
  if (verb === "close" && refusal) {
    Object.assign(row, refusal.change);
    return Response.json({ error: refusal.error }, { status: refusal.status });
  }
  row.closed = verb === "close";
  const owner = row.id;
  if (row.closed) {
    shut.push(...threads.filter((entry) => (entry as { id: string }).id === owner));
    threads = threads.filter((entry) => (entry as { id: string }).id !== owner);
    if (unused.includes(row.id)) lists[base!] = list.filter((entry) => entry !== row);
    // The gateway removes the place of a closed thread.
    const gone = (key: string) => !key.endsWith("/" + row.id);
    stored = { items: stored.items.filter(gone), pinned: stored.pinned.filter(gone),
      groups: stored.groups.map((group) => ({ ...group, items: group.items.filter(gone) })) };
  } else threads = [...threads, ...shut.filter((entry) => (entry as { id: string }).id === owner)];
  return Response.json(row);
}
let shut: object[];

beforeEach(() => {
  lists = { "/api/agents/connie": [listRow("t1", "Homepage copy")], "/api/rooms/website": [listRow("t2", "Pricing table")] };
  posted = []; refusal = undefined; unused = []; shut = [];
  setCapabilitiesForTests({ multiUser: false });
  threads = [copy, pricing, probe];
  activity = {};
  threadGateways = { Studio: true, Old: false };
  roomRow = website;
  stored = { items: [], pinned: [], groups: [] };
  writes = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = threadRoutes(url, init);
    if (answer) return answer;
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs: JSON.parse(String(init?.body ?? "{}")).tabs });
    if (url === "/api/me/sidebar-arrangement") {
      if (init?.method === "PUT") writes.push(stored = JSON.parse(String(init.body)));
      return Response.json(stored);
    }
    if (url === "/api/me/agent-activity") return Response.json({ agents: activity, threads, threadGateways });
    if (url === "/api/agents") return Response.json(agents);
    if (url === "/api/rooms") return Response.json({ items: [roomRow] });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    return Response.json({});
  }));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  feed?.stop();
  document.body.innerHTML = "";
  localStorage.clear();
  history.replaceState(null, "", "/");
  clearCached();
  resetSidebarArrangementForTests();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

/** The setting is read once for each account, so a test sets the shared value by a save. */
async function setTabs(tabs: boolean) {
  const base = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, threadsAsTabs: tabs })));
  await saveDurableMode(true);
  vi.stubGlobal("fetch", base);
}

async function mount(tabs = false, path = "/", search = "") {
  await setTabs(tabs);
  history.replaceState(null, "", path + search);
  feed = startAgentActivity(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <><ToastHost /><Router><Route path="*" component={() =>
    <DurableAgentList selectedPath={path} selectedId={path.startsWith("/chat/") ? decodeURIComponent(path.slice(6)) : undefined}
      visible screen={screenConversation(path, search)} now={Date.now()} relativeTime={() => "3h"} Menu={Menu}
      dismissMenu={() => {}} announceFinish={() => {}} />} /></Router></>, container);
  const view = within(container);
  await vi.waitFor(() => expect(view.getByRole("list", { busy: false })).toBeTruthy());
  await view.findByRole("link", { name: /^#\s*website/ });
  const names = () => [...container.querySelectorAll(".durable-agent-name, .durable-group-name")].map((element) => element.textContent);
  const row = (name: string) => view.getByRole("link", { name: new RegExp("^(#\\s*)?" + name) });
  const menu = (label: string) => {
    view.getByRole("button", { name: label }).click();
    return within(view.getByRole("group", { name: label + " actions" }));
  };
  return { container, view, names, row, menu };
}

const shown = () => document.querySelector("[data-testid^=toast-]")?.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((entry) => entry.textContent === name);

describe("close a thread", () => {
  it("closes an agent thread with the generation of its list, and takes its row away", async () => {
    const { names, menu } = await mount();
    await vi.waitFor(() => expect(names()).toContain("Homepage copy"));
    menu("Homepage copy menu").getByRole("button", { name: "Close thread" }).click();
    await vi.waitFor(() => expect(names()).not.toContain("Homepage copy"));
    expect(posted).toEqual([{ url: "/api/agents/connie/threads/t1/close", body: { generation: 4 } }]);
    await vi.waitFor(() => expect(shown()).toContain("Closed “Homepage copy”"));
    expect(button("Undo")).toBeTruthy();
  });

  const grouped = (): Arrangement => ({
    items: ["agent/connie", "group/launch", "room//website", connieThreadKey, roomThreadKey],
    pinned: [roomThreadKey, connieThreadKey],
    groups: [{ id: "launch", name: "Launch", items: ["agent/connie", connieThreadKey, "room//website"] }],
  });

  it("puts a thread back in its group and in the pins with Undo, and keeps a move made in between", async () => {
    stored = grouped();
    const { names, menu } = await mount();
    await vi.waitFor(() => expect(names()).toContain("Homepage copy"));
    menu("Homepage copy menu").getByRole("button", { name: "Close thread" }).click();
    await vi.waitFor(() => expect(button("Undo")).toBeTruthy());
    await vi.waitFor(() => expect(names()).not.toContain("Homepage copy"));
    menu("Pricing table menu").getByRole("button", { name: "Unpin" }).click();
    await vi.waitFor(() => expect(writes.at(-1)?.pinned).toEqual([]));
    button("Undo")!.click();
    await vi.waitFor(() => expect(names()).toContain("Homepage copy"));
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ ...grouped(), pinned: [connieThreadKey] }));
    expect(posted.at(-1)!.url).toBe("/api/agents/connie/threads/t1/reopen");
    await new Promise((done) => setTimeout(done, 30));
    expect(stored).toEqual({ ...grouped(), pinned: [connieThreadKey] });
  });

  it("puts a thread back at its old place also with Undo at once", async () => {
    stored = grouped();
    const { names, menu } = await mount();
    await vi.waitFor(() => expect(names()).toContain("Homepage copy"));
    menu("Homepage copy menu").getByRole("button", { name: "Close thread" }).click();
    await vi.waitFor(() => expect(button("Undo")).toBeTruthy());
    button("Undo")!.click();
    await vi.waitFor(() => expect(writes.at(-1)).toEqual(grouped()));
    await new Promise((done) => setTimeout(done, 50));
    expect(stored).toEqual(grouped());
    expect(names()).toContain("Homepage copy");
  });

  it("brings back a room thread, and a thread of a linked gateway", async () => {
    lists["/api/agents/scout%40Studio"] = [listRow("t3", "Probe logs")];
    const { names, menu } = await mount();
    for (const name of ["Pricing table", "Probe logs"]) {
      await vi.waitFor(() => expect(names()).toContain(name));
      menu(name + " menu").getByRole("button", { name: "Close thread" }).click();
      await vi.waitFor(() => expect(shown()).toContain(`Closed “${name}”`));
      await vi.waitFor(() => expect(names()).not.toContain(name));
      button("Undo")!.click();
      await vi.waitFor(() => expect(names()).toContain(name));
    }
    expect(posted.map((entry) => entry.url.split("/threads/")[1])).toEqual(["t2/close", "t2/reopen", "t3/close", "t3/reopen"]);
  });

  const close = async (name: string, mounted: Awaited<ReturnType<typeof mount>>) => {
    await vi.waitFor(() => expect(mounted.names()).toContain(name));
    mounted.menu(name + " menu").getByRole("button", { name: "Close thread" }).click();
  };

  it.each([
    ["names the agent of a thread that works", "Homepage copy", "/api/agents/connie", {}, "Stop Connie before closing this thread"],
    ["names the working agents of a room thread", "Pricing table", "/api/rooms/website",
      { workingAgents: [{ id: "a", name: "Ada" }, { id: "b", name: "Bo" }] }, "Stop Ada and Bo before closing this thread"],
    ["names no agent while a mention waits", "Pricing table", "/api/rooms/website", {}, "Stop the agents before closing this thread"],
    ["shows the text of the gateway when the thread changed", "Homepage copy", "/api/agents/connie",
      { generation: 5 }, "Thread changed"],
  ])("keeps the row and %s", async (_case, name, owner, change, message) => {
    expect(lists[owner]).toHaveLength(1);
    refusal = { status: 409, error: "Thread changed", change };
    const mounted = await mount();
    await close(name, mounted);
    await vi.waitFor(() => expect(shown()).toBe(message + "×"));
    expect(document.querySelector('[aria-live="polite"]:not([role])')?.textContent).toBe(message);
    expect(mounted.names()).toContain(name);
    expect(button("Undo")).toBeUndefined();
  });

  it("shows no Undo for a thread that the gateway deleted", async () => {
    unused = ["t1"];
    const mounted = await mount();
    await close("Homepage copy", mounted);
    await vi.waitFor(() => expect(shown()).toBe("Closed “Homepage copy”"));
    expect(button("Undo")).toBeUndefined();
  });

  it("puts the focus on the next row, or on the previous one after the last", async () => {
    stored = { items: [connieThreadKey, roomThreadKey, "agent/connie", "room//website", "agent/scout@Studio", "agent/elder@Old", "thread/Studio/agent/scout/t3"], pinned: [], groups: [] };
    const mounted = await mount();
    await close("Homepage copy", mounted);
    await vi.waitFor(() => expect(document.activeElement).toBe(mounted.row("Pricing table")));
    lists["/api/agents/scout%40Studio"] = [listRow("t3", "Probe logs")];
    await close("Probe logs", mounted);
    await vi.waitFor(() => expect(document.activeElement).toBe(mounted.row("Elder")));
  });

  it("says why Undo failed", async () => {
    const mounted = await mount();
    await close("Homepage copy", mounted);
    await vi.waitFor(() => expect(button("Undo")).toBeTruthy());
    lists = {};
    button("Undo")!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="toast-error"]')).toBeTruthy());
  });

  it("keeps the saved groups with Undo when the sidebar was never open", async () => {
    stored = grouped();
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <ToastHost />, container);
    await closeThreadWithUndo({ id: "t1", agentId: "connie", agentName: "Connie" });
    button("Undo")!.click();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(stored).toEqual(grouped());
  });

  it("does not put an older list back over a later close", async () => {
    const cacheKey = threadListKey("connie");
    lists["/api/agents/connie"] = [listRow("t1", "Homepage copy"), listRow("t9", "Notes")];
    putCached(cacheKey, structuredClone(lists["/api/agents/connie"]));
    const answer = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await answer(input, init);
      // The read after the close is slow. Meanwhile another close reaches the cache.
      if (String(input).endsWith("/threads") && ++reads === 2) {
        putCached(cacheKey, [listRow("t1", "Homepage copy"), { ...listRow("t9", "Notes"), closed: true }]);
      }
      return response;
    }));
    await closeThreadWithUndo({ id: "t1", agentId: "connie", agentName: "Connie" });
    expect(peekCached<{ id: string; closed: boolean }[]>(cacheKey)!.map((row) => [row.id, row.closed]))
      .toEqual([["t1", true], ["t9", true]]);
  });
});
