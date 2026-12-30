// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { saveDurableMode } from "../../api/durable-mode";
import { clearCached } from "../../api/cache";
import { startAgentActivity } from "../../lib/agent-activity";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetSidebarArrangementForTests } from "../../lib/sidebar-arrangement";
import { screenConversation } from "../../lib/unread";
import type { Arrangement } from "../../lib/arrangement";
import { DurableAgentList, type SidebarMenuProps } from "../DurableAgentList";
import { GroupPage } from "../group/GroupPage";
import { PageToolbarSlot } from "../PageToolbar";
import { sidebarSources } from "./sources";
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

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  threads = [copy, pricing, probe];
  activity = {};
  threadGateways = { Studio: true, Old: false };
  roomRow = website;
  stored = { items: [], pinned: [], groups: [] };
  writes = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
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
  dispose = render(() => <Router><Route path="*" component={() =>
    <DurableAgentList selectedPath={path} selectedId={path.startsWith("/chat/") ? decodeURIComponent(path.slice(6)) : undefined}
      visible screen={screenConversation(path, search)} now={Date.now()} relativeTime={() => "3h"} Menu={Menu}
      dismissMenu={() => {}} announceFinish={() => {}} />} /></Router>, container);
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

describe("thread rows", () => {
  it("shows each open thread of an agent, a room and a linked gateway as an item, only with tabs off", async () => {
    const { names, row } = await mount();
    await vi.waitFor(() => expect(names()).toEqual(expect.arrayContaining(["Homepage copy", "Pricing table", "Probe logs"])));
    expect(row("Homepage copy").getAttribute("href")).toBe("/chat/connie?thread=t1");
    expect(row("Homepage copy").textContent).toBe("Homepage copy, thread with Connie3h");
    expect(row("Homepage copy").getAttribute("title")).toBe("Thread with Connie · Draft is ready");
    expect(row("Pricing table").textContent).toContain("thread in website");
    expect(row("Pricing table").getAttribute("href")).toBe("/rooms/website?thread=t2");
    expect(row("Probe logs").getAttribute("title")).toBe("Thread with Scout · Studio · Sent run.log");
    await vi.waitFor(() => expect(stored).toBeTruthy());
  });

  it("shows no thread with tabs on", async () => {
    const { names } = await mount(true);
    await new Promise((done) => setTimeout(done, 20));
    expect(names()).not.toContain("Homepage copy");
  });

  it("marks and selects the thread that is on screen", async () => {
    threads = [{ ...copy, unread: true, working: true }, { ...pricing, unread: true }];
    const { row } = await mount(false, "/rooms/website", "?thread=t2");
    await vi.waitFor(() => expect(row("Homepage copy")).toBeTruthy());
    const unread = row("Homepage copy").closest(".session-row-wrap")!;
    expect(unread.classList.contains("unread")).toBe(true);
    expect(unread.querySelector(".durable-agent-energy")).toBeTruthy();
    expect(unread.querySelector("time")).toBeNull();
    expect(row("Pricing table").getAttribute("aria-current")).toBe("page");
    expect(row("Pricing table").closest(".session-row-wrap")!.classList.contains("unread")).toBe(false);
    expect(row("website").getAttribute("aria-current")).toBeNull();
  });

  it("pins a thread and groups it with an agent and a room", async () => {
    stored = { items: ["group/launch", "agent/connie", "room//website", connieThreadKey, roomThreadKey], pinned: [],
      groups: [{ id: "launch", name: "Launch", items: ["agent/connie", "room//website"] }] };
    const { view, menu } = await mount();
    await vi.waitFor(() => expect(view.getByRole("link", { name: /^Homepage copy/ })).toBeTruthy());
    menu("Homepage copy menu").getByRole("button", { name: "Move to group" }).click();
    within(view.getByRole("group", { name: "Homepage copy menu actions" })).getByRole("button", { name: "Launch" }).click();
    await vi.waitFor(() => expect(writes.at(-1)?.groups[0]!.items).toEqual(["agent/connie", "room//website", connieThreadKey]));
    menu("Pricing table menu").getByRole("button", { name: "Pin" }).click();
    await vi.waitFor(() => expect(writes.at(-1)?.pinned).toEqual([roomThreadKey]));
    const tile = within(view.getByRole("region", { name: "Pinned" })).getByRole("link", { name: /^#\s*Pricing table/ });
    expect(tile.querySelector(".durable-thread-badge")).toBeTruthy();
    expect(tile.textContent).toContain("thread in website");
  });
});

/** An agent whose thread works and has the newest reply, while Main is idle and read. */
const busyThread = {
  running: true, working: { main: false, threads: ["t1"] }, workingThread: "Homepage copy", unread: true, mainUnread: false,
  lastResponseAt: at, lastMessageAt: at, mainMessageAt: at - 60_000, excerpt: "See you", focusThread: "t1",
  threadReply: { thread: "Homepage copy", text: "Done", at },
};

describe("agent and room rows with tabs off", () => {
  const wrap = (link: HTMLElement) => link.closest(".session-row-wrap")!;

  it("shows only the state of Main and of the room itself", async () => {
    activity = { connie: busyThread, "elder@Old": busyThread };
    roomRow = { ...website, working: true };
    threads = [{ ...copy, unread: true, working: true }, { ...pricing, unread: true }];
    const { row } = await mount();
    await vi.waitFor(() => expect(row("Connie").textContent).toContain("See you"));
    expect(wrap(row("Connie")).classList.contains("unread")).toBe(false);
    expect(wrap(row("Connie")).querySelector(".durable-agent-energy")).toBeNull();
    expect(wrap(row("website")).classList.contains("unread")).toBe(false);
    expect(wrap(row("website")).querySelector(".durable-agent-energy")).toBeNull();
    // A linked gateway without a thread list keeps its rows.
    expect(row("Elder").textContent).toContain("Working in Homepage copy");
  });

  it("shows the state of its threads with tabs on", async () => {
    activity = { connie: busyThread };
    roomRow = { ...website, working: true };
    threads = [{ ...pricing, unread: true }];
    const { row } = await mount(true);
    await vi.waitFor(() => expect(row("Connie").textContent).toContain("Working in Homepage copy"));
    expect(wrap(row("website")).classList.contains("unread")).toBe(true);
    expect(wrap(row("website")).querySelector(".durable-agent-energy")).toBeTruthy();
  });

  it("opens Main on a click, not the thread of the newest reply", async () => {
    activity = { connie: busyThread };
    const { row } = await mount();
    await vi.waitFor(() => expect(row("Connie").textContent).toContain("See you"));
    row("Connie").click();
    await vi.waitFor(() => expect(location.pathname).toBe("/chat/connie"));
    expect(location.search).toBe("");
  });
});

describe("places of threads", () => {
  const place = (): Arrangement => ({ items: ["group/launch", connieThreadKey, "agent/connie", "room//website", roomThreadKey, "thread/Studio/agent/scout/t3"],
    pinned: [roomThreadKey], groups: [{ id: "launch", name: "Launch", items: [connieThreadKey] }] });
  const next = () => feed!.refresh();

  it("keeps each place through off, on and off", async () => {
    stored = place();
    const { view, names, menu } = await mount();
    await vi.waitFor(() => expect(names()).toContain("Homepage copy"));
    const before = names();
    await setTabs(true);
    await vi.waitFor(() => expect(names()).not.toContain("Homepage copy"));
    expect(view.queryByRole("region", { name: "Pinned" })).toBeNull();
    expect(view.getByText("Only threads here, shown as tabs")).toBeTruthy();
    // A move of another item saves no new place for a thread.
    menu("Connie menu").getByRole("button", { name: "Move to group" }).click();
    within(view.getByRole("group", { name: "Connie menu actions" })).getByRole("button", { name: "Launch" }).click();
    await vi.waitFor(() => expect(writes.at(-1)?.groups[0]!.items).toEqual([connieThreadKey, "agent/connie"]));
    await setTabs(false);
    await vi.waitFor(() => expect(names()).toContain("Homepage copy"));
    expect(names().join()).toContain("Launch,Homepage copy,Connie");
    expect(before.join()).toContain("Launch,Homepage copy");
    expect(writes.at(-1)?.pinned).toEqual([roomThreadKey]);
  });

  it("puts a new thread at the top and drops the place of a closed one, also with tabs on", async () => {
    stored = place();
    threads = [copy, probe];
    const { names } = await mount();
    await vi.waitFor(() => expect(names()).toContain("Homepage copy"));
    threads = [copy, probe, thread("t9", "Fresh idea", { agentId: "connie" })];
    await next();
    await vi.waitFor(() => expect(names()[0]).toBe("Fresh idea"));
    await setTabs(true);
    threads = [probe];
    // The gateway removes the place of a closed thread.
    stored = { ...stored, items: stored.items.filter((key) => key !== connieThreadKey), groups: [{ id: "launch", name: "Launch", items: [] }] };
    await next();
    threads = [copy, probe];
    await next();
    await setTabs(false);
    // Reopened, it is a new item: its old place is gone.
    await vi.waitFor(() => expect(names()[0]).toBe("Homepage copy"));
  });

  it("keeps the place of a thread whose gateway does not answer or sends no list", async () => {
    stored = place();
    const { names } = await mount();
    await vi.waitFor(() => expect(names()).toContain("Probe logs"));
    const before = names();
    threads = [copy, pricing];
    threadGateways = { Old: false };
    await next();
    await vi.waitFor(() => expect(names()).not.toContain("Probe logs"));
    // It answers, but without a thread list.
    threadGateways = { Studio: false };
    await next();
    threads = [copy, pricing, probe];
    threadGateways = { Studio: true };
    await next();
    await vi.waitFor(() => expect(names()).toEqual(before));
  });
});

describe("threads on the group page", () => {
  it("says with whom or where a thread is, and its last message, under a face with a badge", async () => {
    stored = { items: ["group/g"], pinned: [], groups: [{ id: "g", name: "Launch", items: [connieThreadKey, roomThreadKey] }] };
    await setTabs(false);
    feed = startAgentActivity(() => {});
    const sources = sidebarSources({ selectedPath: "/groups/g", visible: true, screen: {}, now: at, relativeTime: () => "3h" });
    dispose = render(() => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header>
      <Router><Route path="*" component={() => <GroupPage groupId="g" sources={sources} />} /></Router></>}</PageToolbarSlot>, document.body);
    const rows = () => [...document.querySelectorAll("a.group-row")];
    await vi.waitFor(() => expect(rows().map((row) => [".group-row-name", "small", ".group-row-preview"]
      .map((part) => row.querySelector(part)?.textContent))).toEqual([
      ["Homepage copy", "Thread with Connie", "Draft is ready"],
      ["Pricing table", "Thread in #website", "No messages yet"],
    ]));
    expect(rows().every((row) => row.querySelector(".durable-thread-badge"))).toBe(true);
  });
});
