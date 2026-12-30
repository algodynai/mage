// @vitest-environment jsdom
// ALG-1245: start and rename threads from the sidebar, against a fake gateway.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router, useLocation } from "@solidjs/router";
import { createMemo, createResource, createSignal, Show, Suspense, type ParentProps } from "solid-js";
import { saveDurableMode } from "../../api/durable-mode";
import { clearCached } from "../../api/cache";
import { startAgentActivity } from "../../lib/agent-activity";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetSidebarArrangementForTests } from "../../lib/sidebar-arrangement";
import { ToastHost } from "../../lib/toast";
import { screenConversation } from "../../lib/unread";
import type { Arrangement } from "../../lib/arrangement";
import { DurableAgentList, type SidebarMenuProps } from "../DurableAgentList";
import { GroupPage } from "../group/GroupPage";
import { setImpersonationStatus } from "../ImpersonationBanner";
import { PageToolbarSlot } from "../PageToolbar";
import { sidebarSources } from "./sources";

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
let agents: object[];
let rooms: { id: string; name: string; role: string; [key: string]: unknown }[];
type Thread = { id: string; title: string; agentId?: string; roomId?: string; gateway?: string; [key: string]: unknown };
let threads: Thread[];
let threadGateways: Record<string, boolean>;
let stored: Arrangement;
let posted: { url: string; method: string; body: unknown }[];
let failWrites: string | undefined;
let held: Promise<void> | undefined;
let dispose: (() => void) | undefined;
let feed: ReturnType<typeof startAgentActivity> | undefined;

const room = (id: string, name: string, role = "owner") =>
  ({ id, name, role, ownerUserId: "local", pinned: false, unread: false, working: false, roomWorking: false });
const thread = (id: string, title: string, owner: object): Thread =>
  ({ id, title, lastActivityAt: at, unread: false, working: false, ...owner });

/** The thread routes of the gateway, of this computer and of the linked gateway Studio. */
async function threadRoutes(url: string, init?: RequestInit) {
  const match = /^(?:\/api\/relay\/gateways\/(Studio))?\/api\/(agents|rooms)\/([^/]+)\/threads(?:\/([^/]+)\/(rename))?$/.exec(url);
  if (!match) return;
  const [, gateway, kind, rawOwner, id, verb] = match;
  // The gateway takes a linked agent by its qualified ID, and a linked room through the relay.
  const ownerId = decodeURIComponent(rawOwner!);
  const owner = kind === "agents" ? { agentId: ownerId, gateway: ownerId.split("@")[1] } : { roomId: ownerId, gateway };
  if (!init?.method || init.method === "GET") {
    const rows = threads.filter((entry) => entry.agentId === owner.agentId && entry.roomId === owner.roomId)
      .map((entry) => ({ ...entry, closed: false, generation: 1 }));
    return Response.json(kind === "rooms" ? { items: rows } : rows);
  }
  const body = JSON.parse(String(init.body ?? "{}")) as { title?: string };
  posted.push({ url, method: init.method, body });
  await held;
  if (failWrites) return Response.json({ error: failWrites }, { status: 500 });
  if (verb) {
    const row = threads.find((entry) => entry.id === id)!;
    row.title = body.title!;
    return Response.json({ ...row, closed: false, generation: 1 });
  }
  const created = thread("new-" + posted.length, "New thread", { ...owner, lastActivityAt: Date.now() });
  threads = [created, ...threads];
  return Response.json({ ...created, closed: false, generation: 1 }, { status: 201 });
}

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  agents = [{ id: "connie", name: "Connie", role: "Writer", durable: true }, { id: "iris", name: "Iris", durable: false },
    { id: "scout@Studio", name: "Scout", gateway: "Studio", durable: true },
    { id: "elder@Old", name: "Elder", gateway: "Old", durable: true }];
  rooms = [room("website", "website"), room("lobby", "lobby", "read")];
  threads = [thread("t1", "Homepage copy", { agentId: "connie" }), thread("t2", "Pricing table", { roomId: "website" }),
    thread("t3", "Probe logs", { agentId: "scout@Studio", gateway: "Studio" }), thread("t4", "Lobby news", { roomId: "lobby" })];
  threadGateways = { Studio: true, Old: false };
  stored = { items: [], pinned: [], groups: [] };
  posted = [];
  failWrites = undefined;
  held = undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = await threadRoutes(url, init);
    if (answer) return answer;
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs: JSON.parse(String(init?.body ?? "{}")).tabs });
    if (url === "/api/me/sidebar-arrangement") {
      if (init?.method === "PUT") stored = JSON.parse(String(init.body));
      return Response.json(stored);
    }
    if (url === "/api/me/agent-activity") return Response.json({ agents: {}, threads, threadGateways });
    if (url === "/api/agents") return Response.json(agents);
    if (url === "/api/rooms") return Response.json({ items: rooms });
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
  setImpersonationStatus(null);
  vi.unstubAllGlobals();
});

async function setTabs(tabs: boolean) {
  const base = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, threadsAsTabs: tabs })));
  await saveDurableMode(true);
  vi.stubGlobal("fetch", base);
}

const errorShown = () => document.querySelector('[data-testid="toast-error"]')?.textContent;

const props = { visible: true, now: Date.now(), relativeTime: () => "3h" };

async function mount(tabs = false) {
  await setTabs(tabs);
  feed = startAgentActivity(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <><ToastHost /><Router><Route path="*" component={() =>
    <DurableAgentList selectedPath="/" screen={screenConversation("/", "")} {...props} Menu={Menu}
      dismissMenu={() => {}} announceFinish={() => {}} />} /></Router></>, container);
  const view = within(container);
  await vi.waitFor(() => expect(view.getByRole("list", { busy: false })).toBeTruthy());
  await view.findByRole("link", { name: /^#\s*website/ });
  if (!tabs) await view.findByRole("link", { name: /^Homepage copy/ });
  const names = () => [...container.querySelectorAll(".durable-agent-name, .durable-group-name")].map((element) => element.textContent);
  const menu = (label: string) => {
    view.getByRole("button", { name: label }).click();
    return within(view.getByRole("group", { name: label + " actions" }));
  };
  const actions = (label: string) => {
    const open = menu(label);
    const found = open.queryAllByRole("button").map((button) => button.textContent);
    view.getByRole("button", { name: label }).click();
    return found;
  };
  return { container, view, names, menu, actions };
}

describe("start from a row", () => {
  it("is first in the menu of an agent and of a room, opens the thread and shows it at the top", async () => {
    const { view, names, menu, actions } = await mount();
    expect(actions("Connie menu")[0]).toBe("New thread");
    expect(actions("website menu")[0]).toBe("New thread");
    expect(view.queryByRole("button", { name: "New thread" })).toBeNull();
    menu("Connie menu").getByRole("button", { name: "New thread" }).click();
    await vi.waitFor(() => expect(location.pathname + location.search).toBe("/chat/connie?thread=new-1"));
    await vi.waitFor(() => expect(names()[0]).toBe("New thread"));
    expect(posted).toEqual([{ url: "/api/agents/connie/threads", method: "POST", body: {} }]);
  });
});

describe("start from New", () => {
  const list = (open: ReturnType<typeof within>) => [...open.getByRole("group", { name: "New actions" }).querySelectorAll(".session-action")]
    .map((choice) => choice.textContent);
  const openList = async (tabs = false) => {
    const mounted = await mount(tabs);
    mounted.view.getByRole("button", { name: "New" }).click();
    within(mounted.view.getByRole("group", { name: "New actions" })).getByRole("button", { name: "New thread" }).click();
    return mounted;
  };

  it("is the first entry and lists the agents with continuous sessions and then the rooms", async () => {
    const { view, menu } = await mount();
    expect(menu("New").getAllByRole("button")[0]!.textContent).toBe("New thread");
    within(view.getByRole("group", { name: "New actions" })).getByRole("button", { name: "New thread" }).click();
    expect(view.getByText("New thread with")).toBeTruthy();
    expect(list(view)).toEqual(["Connie", "Scout, on Studio", "#website", "#lobby"]);
    expect(view.queryByRole("searchbox")).toBeNull();
    const scout = view.getByRole("button", { name: "Scout, on Studio" });
    expect(scout.getAttribute("title")).toBe("Runs on Studio (linked gateway)");
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Connie"));
    view.getByRole("button", { name: /website$/ }).click();
    await vi.waitFor(() => expect(location.pathname + location.search).toBe("/rooms/website?thread=new-1"));
    expect(posted).toEqual([{ url: "/api/rooms/website/threads", method: "POST", body: {} }]);
  });

  it("searches by a part of the name, without regard to case, with more than 6 agents and rooms", async () => {
    rooms = [...rooms, room("garden", "Garden"), room("kitchen", "kitchen"), room("studio", "studio")];
    const { view } = await openList();
    const search = view.getByRole("searchbox", { name: "Find an agent or room" });
    expect(search.getAttribute("placeholder")).toBe("Find an agent or room");
    await vi.waitFor(() => expect(document.activeElement).toBe(search));
    fireEvent.input(search, { target: { value: "  aRd" } });
    expect(list(view)).toEqual(["#Garden"]);
    fireEvent.input(search, { target: { value: "" } });
    expect(list(view)).toHaveLength(7);
  });

  it("keeps the open menu and its focus when the rooms are read again", async () => {
    const { view } = await openList();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Connie"));
    const focused = document.activeElement;
    rooms = [...rooms, room("garden", "Garden")];
    window.dispatchEvent(new Event("focus"));
    await view.findByRole("link", { name: /^#\s*Garden/ });
    expect(document.activeElement).toBe(focused);
    expect(list(view)).toEqual(["Connie", "Scout, on Studio", "#website", "#lobby"]);
  });

  it("keeps the entries of the closed list, and their focus, when the rooms are read again", async () => {
    const { view, menu } = await mount();
    const first = menu("New").getAllByRole("button")[0]!;
    first.focus();
    rooms = [...rooms, room("garden", "Garden")];
    window.dispatchEvent(new Event("focus"));
    await view.findByRole("link", { name: /^#\s*Garden/ });
    expect(document.activeElement).toBe(first);
  });

  it("starts a thread of an agent of a linked gateway", async () => {
    const { view } = await openList();
    view.getByRole("button", { name: "Scout, on Studio" }).click();
    await vi.waitFor(() => expect(location.pathname + location.search).toBe("/chat/scout%40Studio?thread=new-1"));
    expect(posted[0]!.url).toBe("/api/agents/scout%40Studio/threads");
  });

  it("has no New thread with tabs on, and none when nothing takes a thread", async () => {
    agents = [{ id: "iris", name: "Iris", durable: false }];
    const on = await mount(true);
    expect(on.actions("New")[0]).not.toBe("New thread");
    expect(on.actions("website menu")).not.toContain("New thread");
    dispose?.();
    feed?.stop();
    document.body.innerHTML = "";
    clearCached();
    rooms = [];
    threads = [];
    await setTabs(false);
    feed = startAgentActivity(() => {});
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() => <DurableAgentList selectedPath="/" screen={screenConversation("/", "")}
      {...props} Menu={Menu} dismissMenu={() => {}} announceFinish={() => {}} />} /></Router>, container);
    const view = within(container);
    await view.findByRole("link", { name: /^Iris/ });
    view.getByRole("button", { name: "New" }).click();
    expect(within(view.getByRole("group", { name: "New actions" })).queryByRole("button", { name: "New thread" })).toBeNull();
  });
});

describe("who takes a thread", () => {
  it("has no New thread for an agent without continuous sessions, or on a gateway that keeps its tabs", async () => {
    const { actions } = await mount();
    expect(actions("Iris menu")).not.toContain("New thread");
    expect(actions("Elder menu")).not.toContain("New thread");
    expect(actions("Scout menu")[0]).toBe("New thread");
    expect(actions("lobby menu")[0]).toBe("New thread");
  });
});

describe("a start that does not go through", () => {
  it("opens nothing and says why, and a second click while it runs does nothing", async () => {
    failWrites = "The agent is not ready.";
    let release = () => {};
    held = new Promise((resolve) => { release = resolve; });
    const { names, menu } = await mount();
    const before = names();
    menu("Connie menu").getByRole("button", { name: "New thread" }).click();
    menu("website menu").getByRole("button", { name: "New thread" }).click();
    release();
    await vi.waitFor(() => expect(errorShown()).toContain("The agent is not ready."));
    expect(location.pathname).toBe("/");
    expect(names()).toEqual(before);
    expect(posted.map((post) => post.url)).toEqual(["/api/agents/connie/threads"]);
    failWrites = undefined;
    menu("website menu").getByRole("button", { name: "New thread" }).click();
    await vi.waitFor(() => expect(location.pathname).toBe("/rooms/website"));
  });

  it("is not offered while an admin views the app as another person", async () => {
    setImpersonationStatus({ active: true, target: { id: "u1", name: "Ada", email: "ada@e2e.test" } } as never);
    const { actions } = await mount();
    expect(actions("New")).not.toContain("New thread");
    expect(actions("Connie menu")).not.toContain("New thread");
    expect(actions("website menu")).not.toContain("New thread");
  });
});

describe("start from Add on a group page", () => {
  const places = () => stored.groups[0]?.items;

  it("lists the agents and rooms in place of all the content, and puts the thread first in the group", async () => {
    stored = { items: ["group/g", "agent/connie"], pinned: [], groups: [{ id: "g", name: "Launch", items: ["room//website"] }] };
    await setTabs(false);
    feed = startAgentActivity(() => {});
    const sources = sidebarSources({ selectedPath: "/groups/g", screen: {}, ...props });
    dispose = render(() => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header>
      <Router><Route path="*" component={() => <GroupPage groupId="g" sources={sources} />} /></Router></>}</PageToolbarSlot>, document.body);
    const view = within(document.body);
    fireEvent.click(await view.findByRole("button", { name: "Add" }));
    const menu = () => within(view.getByRole("group", { name: "Add to group" }));
    await vi.waitFor(() => expect(menu().getAllByRole("button")[0]!.textContent).toBe("New thread"));
    fireEvent.click(menu().getByRole("button", { name: "New thread" }));
    expect(menu().getByText("New thread with")).toBeTruthy();
    expect(menu().queryByText("Move to this group")).toBeNull();
    expect(menu().queryByRole("searchbox")).toBeNull();
    fireEvent.click(menu().getByRole("button", { name: "Connie" }));
    expect(view.queryByRole("group", { name: "Add to group" })).toBeNull();
    await vi.waitFor(() => expect(location.pathname + location.search).toBe("/chat/connie?thread=new-1"));
    await vi.waitFor(() => expect(places()).toEqual(["thread//agent/connie/new-1", "room//website"]));
  });
});

describe("rename from the row", () => {
  const field = (view: ReturnType<typeof within>) => view.getByRole("textbox", { name: "Thread name" }) as HTMLInputElement;
  const rename = async (title: string) => {
    const mounted = await mount();
    mounted.menu(title + " menu").getByRole("button", { name: "Rename" }).click();
    return { ...mounted, input: field(mounted.view) };
  };
  const type = (input: HTMLInputElement, value: string) => {
    fireEvent.input(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter" });
  };

  it("takes at most 80 characters and shows the new name in the row", async () => {
    const { names, input } = await rename("Homepage copy");
    expect(input.value).toBe("Homepage copy");
    expect(input.maxLength).toBe(80);
    type(input, "Launch copy");
    await vi.waitFor(() => expect(names()).toContain("Launch copy"));
    expect(posted).toEqual([{ url: "/api/agents/connie/threads/t1/rename", method: "POST", body: { title: "Launch copy" } }]);
  });

  it("renames a thread of a room and of a linked gateway", async () => {
    const { names, view, menu, input } = await rename("Pricing table");
    type(input, "Prices");
    await vi.waitFor(() => expect(names()).toContain("Prices"));
    menu("Probe logs menu").getByRole("button", { name: "Rename" }).click();
    type(field(view), "Probe report");
    await vi.waitFor(() => expect(names()).toContain("Probe report"));
    expect(posted.map((post) => post.url)).toEqual(["/api/rooms/website/threads/t2/rename", "/api/agents/scout%40Studio/threads/t3/rename"]);
  });

  it("keeps the typed text when the activity is read again", async () => {
    const { view, input } = await rename("Homepage copy");
    fireEvent.input(input, { target: { value: "Half typed" } });
    threads = threads.map((entry) => ({ ...entry, lastActivityAt: at + 1 }));
    await feed!.refresh();
    expect(field(view)).toBe(input);
    expect(input.value).toBe("Half typed");
  });

  it("keeps the old name and says why when the rename fails", async () => {
    failWrites = "That name is taken.";
    const { names, input } = await rename("Homepage copy");
    type(input, "Launch copy");
    await vi.waitFor(() => expect(errorShown()).toContain("That name is taken."));
    expect(names()).toContain("Homepage copy");
    expect(names()).not.toContain("Launch copy");
  });

  it("is not offered to a member who can only chat in the room, or to an admin who views as another person", async () => {
    const { actions } = await mount();
    expect(actions("Lobby news menu")).not.toContain("Rename");
    expect(actions("Pricing table menu")).toContain("Rename");
    setImpersonationStatus({ active: true, target: { id: "u1", name: "Ada", email: "ada@e2e.test" } } as never);
    expect(actions("Homepage copy menu")).not.toContain("Rename");
    expect(actions("Pricing table menu")).not.toContain("Rename");
  });
});

it("selects the row of a new thread that comes while its page still loads", async () => {
  let release = () => {};
  const loading = new Promise<string>((resolve) => { release = () => resolve("Connie's page"); });
  await setTabs(false);
  feed = startAgentActivity(() => {});
  const Shell = (shell: ParentProps) => {
    const location = useLocation();
    const screen = createMemo(() => screenConversation(location.pathname, location.search));
    return <>
      <DurableAgentList selectedPath={location.pathname} screen={screen()} {...props} Menu={Menu} dismissMenu={() => {}} announceFinish={() => {}} />
      <Suspense>{shell.children}</Suspense>
    </>;
  };
  // The router waits for this read before it ends the page change.
  const AgentPage = () => { const [page] = createResource(() => loading); return <p>{page()}</p>; };
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <Router root={Shell}><Route path="/" /><Route path="/chat/:id" component={AgentPage} /></Router>, container);
  const view = within(container);
  fireEvent.click(await view.findByRole("button", { name: "Connie menu" }));
  view.getByRole("button", { name: "New thread" }).click();
  const row = await view.findByRole("link", { name: /^New thread, thread with Connie/ });
  release();
  await view.findByText("Connie's page");
  await vi.waitFor(() => expect(row.getAttribute("aria-current")).toBe("page"));
  expect(row.classList.contains("active")).toBe(true);
});

it("starts a thread from a pinned tile of an agent and of a room, with its menu opened by the keyboard", async () => {
  stored = { items: [], pinned: ["agent/connie", "room//website"], groups: [] };
  const { view } = await mount();
  const tiles = within(view.getByRole("region", { name: "Pinned" }));
  const start = async (name: RegExp, id: string) => {
    fireEvent.keyDown(tiles.getByRole("link", { name }), { key: "F10", shiftKey: true });
    const first = within(view.getByRole("group", { name: /menu actions$/ })).getAllByRole("button")[0]!;
    expect(first.textContent).toBe("New thread");
    first.click();
    await vi.waitFor(() => expect(location.search).toBe("?thread=" + id));
  };
  await start(/^Connie/, "new-1");
  await start(/website/, "new-2");
  expect(posted.map((post) => post.url)).toEqual(["/api/agents/connie/threads", "/api/rooms/website/threads"]);
});
