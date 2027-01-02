// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { saveDurableMode } from "../api/durable-mode";
import { clearCached } from "../api/cache";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { resetExtensionItemsForTests } from "../lib/extension-items";
import { resetSidebarArrangementForTests } from "../lib/sidebar-arrangement";
import { ToastHost } from "../lib/toast";
import type { Arrangement } from "../lib/arrangement";
import { PageToolbarSlot } from "../components/PageToolbar";
import { ExtensionItem } from "./ExtensionItem";
import { setImpersonationStatus } from "../components/ImpersonationBanner";

const jar = (id: string, title: string) => ({ type: "jar", id, key: `ext//pantry/jar/${id}`, title, path: `/x/pantry/jar/${id}` });
const pantry = (items: object[] = [jar("plum", "Plum jam"), jar("figs", "Figs")]) => ({ id: "pantry", name: "Pantry", status: "ok",
  types: [{ id: "jar", name: "Jar", icon: "archive" }], entries: [{ name: "New jar", icon: "plus", path: "/x/pantry/new" }], items });
const broken = { id: "pantry", name: "Pantry", status: "unavailable" };
const unavailable = "This item is not available";

let answer: () => Response;
const agents = [{ id: "lead", name: "Project Lead" }, { id: "scout@Mac-Studio", name: "Scout", gateway: "Mac-Studio" }];
let stored: Arrangement;
let writes: Arrangement[];
let durable: boolean;
let dispose: (() => void) | undefined;
const give = (...extensions: object[]) => { answer = () => Response.json({ extensions }); };
const studio = (items: object[] = [jar("plum", "Studio plum"), jar("figs", "Studio figs")], rest: object = {}) =>
  ({ gateway: "Mac-Studio", status: "ok", extensions: [{ ...pantry(items), ...rest }] });
const away = { gateway: "Mac-Studio", status: "unavailable" };
const giveBoth = (local: object[], ...linked: object[]) => { answer = () => Response.json({ extensions: local, linked }); };
const views = "/api/relay/extension-views";
/** The linked page that the local gateway prepared for the nth view. */
const viewOf = (n: number, path: string) => `${views}/${String(n).repeat(43)}${path}`;
let prepared: { gateway: string; extensionId: string; url: string }[];

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  stored = { items: [], pinned: [], groups: [{ id: "g1", name: "Autumn", items: ["agent/connie"] }] };
  writes = [];
  prepared = [];
  durable = true;
  give(pantry());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/me/durable-mode") return Response.json({ enabled: durable, threadsAsTabs: true });
    if (url === "/api/me/sidebar-extensions") return answer();
    if (url === "/api/agents") return Response.json(agents);
    if (url === views) {
      const body = JSON.parse(String(init!.body));
      prepared.push(body);
      const pageUrl = viewOf(prepared.length, body.url);
      return Response.json({ handle: pageUrl.split("/")[4], pageUrl, gateway: body.gateway, expiresAt: "2030-01-01T00:00:00.000Z" }, { status: 201 });
    }
    if (url === "/api/me/sidebar-arrangement") {
      if (init?.method === "PUT") writes.push(stored = JSON.parse(String(init.body)));
      return Response.json(stored);
    }
    return Response.json({});
  }));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
  clearCached();
  resetSidebarArrangementForTests();
  resetExtensionItemsForTests();
  resetCapabilitiesForTests();
  setImpersonationStatus(null);
  vi.unstubAllGlobals();
});

async function mount(path: string) {
  await saveDurableMode(durable);
  history.replaceState(null, "", path);
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <><ToastHost /><Router><Route path={["/items/new", "/items/:extension/:type/:id", "/items/:gateway/:extension/:type/:id"]} component={() =>
    <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><ExtensionItem /></>}</PageToolbarSlot>} />
    <Route path="/chat/:agent" component={() => <p>Chat page</p>} /></Router></>, container);
  const view = within(container);
  const frame = () => container.querySelector("iframe");
  const framed = async (src: string) => vi.waitFor(() => expect(frame()?.getAttribute("src")).toBe(src));
  /** A message as a page sends it. jsdom gives each frame of the document its own window. */
  const post = (data: unknown, source: Window | null = frame()!.contentWindow) =>
    window.dispatchEvent(new MessageEvent("message", { data, source }));
  return { container, view, frame, framed, post };
}
const changed = () => window.dispatchEvent(new Event("sidebar-changed"));
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("the page of an item", () => {
  it("shows the title and the page of the item in the sandbox", async () => {
    const { view, frame, framed } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    expect(view.getByRole("heading", { name: "Plum jam" })).toBeTruthy();
    expect(frame()!.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox");
    expect(document.title).toContain("Plum jam");
  });

  it("says that an unknown item is not available, and opens it when a later read has it", async () => {
    give(pantry([]));
    const { view, framed } = await mount("/items/pantry/jar/plum");
    await vi.waitFor(() => expect(view.getByText(unavailable)).toBeTruthy());
    give(pantry());
    changed();
    await framed("/x/pantry/jar/plum");
  });

  it("offers Try again when the first read fails", async () => {
    answer = () => new Response(null, { status: 500 });
    const { view, framed } = await mount("/items/pantry/jar/plum");
    const retry = await view.findByRole("button", { name: "Try again" });
    give(pantry());
    retry.click();
    await framed("/x/pantry/jar/plum");
  });

  it("keeps the same frame over a missed read and a new title, and drops it when the item is gone", async () => {
    const { view, frame, framed } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    const first = frame();
    give(broken);
    changed();
    await settle();
    expect(frame()).toBe(first);
    give(pantry([jar("plum", "Quince")]));
    changed();
    await vi.waitFor(() => expect(view.getByRole("heading", { name: "Quince" })).toBeTruthy());
    expect(frame()).toBe(first);
    give(pantry([]));
    changed();
    await vi.waitFor(() => expect(view.getByText(unavailable)).toBeTruthy());
  });

  it("opens an entry page only when an entry has its path", async () => {
    const { view, framed } = await mount("/items/new?entry=%2Fx%2Fpantry%2Fnew");
    await framed("/x/pantry/new");
    expect(view.getByRole("heading", { name: "New jar" })).toBeTruthy();
    dispose!();
    document.body.innerHTML = "";
    const other = await mount("/items/new?entry=%2Fx%2Fpantry%2Fother");
    await vi.waitFor(() => expect(other.view.getByText(unavailable)).toBeTruthy());
  });

  it("opens no entry page during impersonation", async () => {
    setImpersonationStatus({ active: true } as never);
    const { view, frame } = await mount("/items/new?entry=%2Fx%2Fpantry%2Fnew");
    await vi.waitFor(() => expect(view.getByText(unavailable)).toBeTruthy());
    expect(frame()).toBeNull();
  });

  it("asks to turn on Natural conversations, without a read", async () => {
    durable = false;
    const { view } = await mount("/items/pantry/jar/plum");
    await vi.waitFor(() => expect(view.getByRole("link", { name: "Open Settings" })).toBeTruthy());
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).not.toContain("/api/me/sidebar-extensions");
  });
});

describe("the messages of a page", () => {
  const navigate = (type: string, id: string, kind = "mage:navigate") => ({ type: kind, item: { type, id }, extra: 1 });

  it("opens another item on navigate, and Back returns", async () => {
    const { framed, post } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    post(navigate("jar", "figs"));
    await framed("/x/pantry/jar/figs");
    expect(location.pathname).toBe("/items/pantry/jar/figs");
    history.back();
    await framed("/x/pantry/jar/plum");
  });

  it("ignores a message of another window", async () => {
    const { framed, post } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    const other = document.body.appendChild(document.createElement("iframe"));
    post(navigate("jar", "figs"), other.contentWindow);
    post(navigate("jar", "figs"), window);
    await settle();
    expect(location.pathname).toBe("/items/pantry/jar/plum");
  });

  it("says that an unknown item is not available, and stays", async () => {
    const { framed, post } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    post(navigate("jar", "quince"));
    await vi.waitFor(() => expect(document.body.textContent).toContain("This item is not available."));
    expect(location.pathname).toBe("/items/pantry/jar/plum");
  });

  it("reads again for the item that a message names", async () => {
    const { framed, post } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    give(pantry([jar("plum", "Plum jam"), jar("new", "Quince")]));
    post(navigate("jar", "new"));
    await framed("/x/pantry/jar/new");
  });

  it("replaces the form of an entry with a created item, and moves nothing without a group", async () => {
    history.pushState(null, "", "/items/pantry/jar/plum");
    const before = history.length;
    const { framed, post } = await mount("/items/new?entry=%2Fx%2Fpantry%2Fnew");
    await framed("/x/pantry/new");
    post(navigate("jar", "figs", "mage:created"));
    await framed("/x/pantry/jar/figs");
    expect(history.length).toBe(before);
    expect(writes).toEqual([]);
  });

  it("puts a created item first in the group of Add", async () => {
    const { framed, post } = await mount("/items/new?entry=%2Fx%2Fpantry%2Fnew&group=g1");
    await framed("/x/pantry/new");
    post(navigate("jar", "figs", "mage:created"));
    await framed("/x/pantry/jar/figs");
    expect(writes.at(-1)!.groups[0]!.items).toEqual(["ext//pantry/jar/figs", "agent/connie"]);
  });

  it("opens a created item when the group of Add is gone", async () => {
    const { framed, post } = await mount("/items/new?entry=%2Fx%2Fpantry%2Fnew&group=gone");
    await framed("/x/pantry/new");
    post(navigate("jar", "figs", "mage:created"));
    await framed("/x/pantry/jar/figs");
    expect(writes).toEqual([]);
  });

  it("still puts an item from Add in its group, and opens nothing, when the person left", async () => {
    const { framed, post } = await mount("/items/new?entry=%2Fx%2Fpantry%2Fnew&group=g1");
    await framed("/x/pantry/new");
    post(navigate("jar", "figs", "mage:created"));
    history.pushState(null, "", "/items/pantry/jar/plum");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.waitFor(() => expect(writes.at(-1)?.groups[0]!.items[0]).toBe("ext//pantry/jar/figs"));
    await settle();
    expect(location.pathname).toBe("/items/pantry/jar/plum");
  });

  it("opens nothing when the person left before the answer", async () => {
    const { framed, post } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    post(navigate("jar", "figs"));
    history.pushState(null, "", "/items/pantry/jar/other");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(location.pathname).toBe("/items/pantry/jar/other");
  });
});

describe("the page of a linked item", () => {
  const path = "/items/Mac-Studio/pantry/jar/plum";

  it("shows the title, the gateway, Reload, and the page of that gateway", async () => {
    giveBoth([pantry()], studio());
    const { view, container, frame, framed } = await mount(path);
    await framed(viewOf(1, "/x/pantry/jar/plum"));
    expect(prepared).toEqual([{ gateway: "Mac-Studio", extensionId: "pantry", url: "/x/pantry/jar/plum" }]);
    const header = within(container.querySelector("header")!);
    expect(header.getByRole("heading", { name: "Studio plum" })).toBeTruthy();
    expect(header.getByText("@Mac-Studio")).toBeTruthy();
    expect(view.getAllByRole("button", { name: "Reload" })).toHaveLength(1);
    expect(frame()!.getAttribute("title")).toBe("Studio plum view");
    header.getByRole("button", { name: "Reload" }).click();
    await framed(viewOf(2, "/x/pantry/jar/plum"));
  });

  it("opens the local item with the same ID at the local address", async () => {
    giveBoth([pantry()], studio());
    const { view, framed } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    expect(view.getByRole("heading", { name: "Plum jam" })).toBeTruthy();
    expect(view.queryByText("@Mac-Studio")).toBeNull();
    expect(view.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("keeps the open page over a missed read of its gateway or its extension", async () => {
    giveBoth([], studio());
    const { frame, framed } = await mount(path);
    await framed(viewOf(1, "/x/pantry/jar/plum"));
    const first = frame();
    for (const missed of [away, studio([], { status: "unavailable" })]) {
      giveBoth([pantry()], missed);
      changed();
      await settle();
      expect(frame()).toBe(first);
    }
    expect(prepared).toHaveLength(1);
  });

  it("says that the gateway of a missing item can be offline", async () => {
    giveBoth([pantry()], away);
    const { view } = await mount(path);
    await vi.waitFor(() => expect(view.getByText(unavailable)).toBeTruthy());
    expect(view.getByText("Its gateway can be offline, its extension can be off or not answering, or you can’t open it.")).toBeTruthy();
  });

  it("opens an item of the same gateway and extension on navigate", async () => {
    giveBoth([pantry()], studio());
    const { framed, post } = await mount(path);
    await framed(viewOf(1, "/x/pantry/jar/plum"));
    const other = document.body.appendChild(document.createElement("iframe"));
    post({ type: "mage:navigate", item: { type: "jar", id: "figs" } }, other.contentWindow);
    await settle();
    expect(location.pathname).toBe(path);
    post({ type: "mage:navigate", item: { type: "jar", id: "figs" }, gateway: "elsewhere" });
    await framed(viewOf(2, "/x/pantry/jar/figs"));
    expect(location.pathname).toBe("/items/Mac-Studio/pantry/jar/figs");
  });

  it("does nothing for the two messages of a panel page", async () => {
    giveBoth([pantry()], studio());
    const { view, framed, post } = await mount(path);
    await framed(viewOf(1, "/x/pantry/jar/plum"));
    post({ type: "mage:open-log", run: "run-1", item: { type: "jar", id: "figs" } });
    post({ type: "mage:answer", item: { type: "jar", id: "figs" } });
    await settle();
    expect(location.pathname).toBe(path);
    expect(view.queryByText("This log is not available.")).toBeNull();
  });

  it("replaces the entry page of a gateway with a created item, first in the group", async () => {
    giveBoth([pantry()], studio([{ ...jar("figs", "Studio figs"), key: "ext/Mac-Studio/pantry/jar/figs" }]));
    history.pushState(null, "", path);
    const before = history.length;
    const { view, framed, post } = await mount("/items/new?entry=%2Fx%2Fpantry%2Fnew&gateway=Mac-Studio&group=g1");
    await framed(viewOf(1, "/x/pantry/new"));
    expect(view.getByRole("heading", { name: "New jar" })).toBeTruthy();
    expect(view.getByText("@Mac-Studio")).toBeTruthy();
    post({ type: "mage:created", item: { type: "jar", id: "figs" } });
    await framed(viewOf(2, "/x/pantry/jar/figs"));
    expect(location.pathname).toBe("/items/Mac-Studio/pantry/jar/figs");
    expect(history.length).toBe(before);
    expect(writes.at(-1)!.groups[0]!.items).toEqual(["ext/Mac-Studio/pantry/jar/figs", "agent/connie"]);
  });
});

describe("an item that opens a thread", () => {
  const talk = (agentId: string) =>
    ({ type: "jar", id: "talk", key: "ext//pantry/jar/talk", title: "Talk", thread: { agentId, id: "t-1" } });
  const chat = () => location.pathname + location.search;

  it("goes from its item address to its chat", async () => {
    give(pantry([talk("cook")]));
    history.pushState(null, "", "/items/pantry/jar/plum");
    const before = history.length;
    await mount("/items/pantry/jar/talk");
    await vi.waitFor(() => expect(chat()).toBe("/chat/cook?thread=t-1"));
    expect(history.length).toBe(before);
  });

  it("goes to the chat of a linked item with its qualified agent", async () => {
    giveBoth([], studio([talk("cook@Mac-Studio")]));
    await mount("/items/Mac-Studio/pantry/jar/talk");
    await vi.waitFor(() => expect(chat()).toBe("/chat/cook%40Mac-Studio?thread=t-1"));
  });

  it.each(["mage:navigate", "mage:created"])("opens the chat on %s", async (type) => {
    give(pantry([jar("plum", "Plum jam"), talk("cook")]));
    const { framed, post } = await mount("/items/pantry/jar/plum");
    await framed("/x/pantry/jar/plum");
    post({ type, item: { type: "jar", id: "talk" } });
    await vi.waitFor(() => expect(chat()).toBe("/chat/cook?thread=t-1"));
  });
});

// ALG-1294: the page of a list. Seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
const entry = { type: "list", id: "all", key: "ext//projects/list/all", title: "Projects", list: "project" };
const project = (id: string, more: object = {}, agentId = "lead") => ({ type: "project", id, key: "ext//projects/project/" + id,
  title: id, thread: { agentId, id: "t-" + id, ...(agentId === "lead" && { role: "Lead" }) }, ...more });
const projects = (...items: object[]) => ({ id: "projects", name: "Projects", status: "ok", entries: [], items,
  types: [{ id: "list", name: "Project list", icon: "folder-kanban" }, { id: "project", name: "Project", icon: "square-kanban" }] });
const listPath = "/items/projects/list/all";

/** The sections of the page: each heading with the titles of its rows. */
const sections = (container: HTMLElement) => [...container.querySelectorAll("section")].map((section) =>
  [section.querySelector("h2")!.textContent, ...[...section.querySelectorAll("a h3")].map((title) => title.textContent)]);

describe("the page of a list", () => {
  it("shows the items of all gateways, those with a question first, then the newest", async () => {
    giveBoth([projects(entry,
      project("Orchard", { activityAt: 30, lastMessage: "Lead: The gate is done.", tasks: { done: 5, total: 7 }, workers: 1 }),
      project("Kiln", { activityAt: 10, question: "Which clay do you want for the tiles?", lastMessage: "Lead: Ready.",
        tasks: { done: 0, total: 0 }, workers: 0 }),
      project("Cellar", { activityAt: 40, lastMessage: "You: Count them.", tasks: { done: 1, total: 4 }, workers: 2 }),
      project("Attic", { activityAt: 20, working: true, tasks: { done: 2, total: 2 }, workers: 0 }),
    )], studio([], { ...projects(entry,
      project("Barn", { activityAt: 25, working: true, lastMessage: "Scout: Sweeping." }, "scout@Mac-Studio"),
      project("Shed", { activityAt: 5 }, "scout@Mac-Studio"),
    ) }));
    const { view, container, frame } = await mount(listPath);
    const row = (title: string) => view.getByRole("heading", { level: 3, name: title }).closest("a")!;
    await vi.waitFor(() => expect(within(row("Barn")).getByText("Scout")).toBeTruthy());
    expect(frame()).toBeNull();
    const header = within(container.querySelector("header")!);
    expect(header.getByRole("heading", { name: "Projects" })).toBeTruthy();
    expect(header.getByText("1 needs you")).toBeTruthy();
    expect(document.title).toContain("Projects");
    expect(sections(container)).toEqual([["Needs you1", "Kiln"], ["Other projects5", "Cellar", "Orchard", "Barn", "Attic", "Shed"]]);

    const said = (title: string) => [...row(title).querySelectorAll("p")].map((line) => line.textContent);
    expect(said("Kiln")).toEqual(["Which clay do you want for the tiles?", "No tasks yet", "No workers running"]);
    expect(said("Orchard")).toEqual(["The gate is done.", "1 worker", "5 of 7 tasks done"]);
    expect(said("Cellar")).toEqual(["You: Count them.", "2 workers", "1 of 4 tasks done"]);
    expect(said("Attic")).toEqual(["2 of 2 tasks done", "Working"]);
    // An older gateway gives no numbers.
    expect(said("Barn")).toEqual(["Sweeping.", "Working"]);
    expect(said("Shed")).toEqual([]);

    expect(within(row("Orchard")).getByText("Project Lead")).toBeTruthy();
    expect(within(row("Orchard")).queryByText(/^@/)).toBeNull();
    expect(within(row("Barn")).getByText("@Mac-Studio")).toBeTruthy();
    expect(row("Orchard").getAttribute("href")).toBe("/chat/lead?thread=t-Orchard");
    row("Kiln").click();
    await vi.waitFor(() => expect(view.getByText("Chat page")).toBeTruthy());
  });
});

describe("the pills of a row on the page of a list", () => {
  const hook = { icon: "webhook", text: "PR check failed" };
  const daily = { icon: "calendar-clock", text: "Daily 08:00" };

  it("shows the first label and the number of the others, with all texts for the tooltip and the name", async () => {
    give(projects(entry, project("Billing", { pills: [hook] }),
      project("Release", { pills: [daily, hook, { icon: "webhook", text: "<b>Bold</b>" }] }),
      project("Docs"), project("Attic", { pills: [] })));
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(sections(container)).toHaveLength(1));
    const row = (title: string) => view.getByRole("heading", { level: 3, name: title }).closest("a")!;

    const one = within(row("Billing")).getByRole("img", { name: "PR check failed" });
    expect(one.textContent).toBe("PR check failed");
    expect(one.title).toBe("PR check failed");

    const three = within(row("Release")).getByRole("img", { name: "Daily 08:00, PR check failed, <b>Bold</b>" });
    expect(three.textContent).toBe("Daily 08:00+2");
    expect(three.title).toBe("Daily 08:00, PR check failed, <b>Bold</b>");

    expect(within(row("Docs")).queryByRole("img")).toBeNull();
    expect(within(row("Attic")).queryByRole("img")).toBeNull();
  });

  it("shows a label with markup as plain text", async () => {
    give(projects(entry, project("Billing", { pills: [{ icon: "webhook", text: "<b>Bold</b>" }] })));
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(view.getByText("<b>Bold</b>")).toBeTruthy());
    expect(container.querySelector("b")).toBeNull();
  });
});

describe("a list page without its items", () => {
  const studioAway = { gateway: "Mac-Studio", status: "unavailable" };
  const theirs = (...items: object[]) => ({ gateway: "Mac-Studio", status: "ok", extensions: [projects(...items)] });
  const read = async () => { changed(); await settle(); };

  it("says that there is none, and counts all of them without a question", async () => {
    giveBoth([projects(entry)]);
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(view.getByText("No projects yet")).toBeTruthy());
    expect(within(container.querySelector("header")!).queryByText(/you$/)).toBeNull();
    giveBoth([projects(entry, project("Kiln"))]);
    await read();
    expect(view.queryByText("No projects yet")).toBeNull();
    expect(sections(container)).toEqual([["All projects1", "Kiln"]]);
    giveBoth([projects(entry, project("Kiln", { question: "Which clay?" }), project("Attic", { question: "Which box?" }))]);
    await read();
    expect(within(container.querySelector("header")!).getByText("2 need you")).toBeTruthy();
    expect(sections(container).map(([heading]) => heading)).toEqual(["Needs you2"]);
  });

  it("stays while the only gateway that has it does not answer, and says so", async () => {
    giveBoth([], theirs(entry, project("Barn", {}, "scout@Mac-Studio")));
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(sections(container)).toEqual([["All projects1", "Barn"]]));
    giveBoth([], studioAway);
    await read();
    expect(view.getByText("Mac-Studio did not answer.")).toBeTruthy();
    expect(view.queryByText("No projects yet")).toBeNull();
    expect(within(container.querySelector("header")!).getByRole("heading", { name: "Projects" })).toBeTruthy();
    giveBoth([], theirs(entry, project("Barn", {}, "scout@Mac-Studio")));
    await read();
    expect(sections(container)).toEqual([["All projects1", "Barn"]]);
    expect(view.queryByText("Mac-Studio did not answer.")).toBeNull();
  });

  it("keeps the local items while a linked gateway does not answer, and names it when none is left", async () => {
    giveBoth([projects(entry, project("Kiln"))], theirs(entry, project("Barn", {}, "scout@Mac-Studio")));
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(sections(container)).toEqual([["All projects2", "Kiln", "Barn"]]));
    giveBoth([projects(entry, project("Kiln"))], studioAway);
    await read();
    expect(sections(container)).toEqual([["All projects1", "Kiln"]]);
    expect(view.queryByText("Mac-Studio did not answer.")).toBeNull();
    giveBoth([projects(entry)], studioAway);
    await read();
    expect(view.getByText("Mac-Studio did not answer.")).toBeTruthy();
    expect(view.queryByText("No projects yet")).toBeNull();
  });

  it("stays while the local extension misses a read, and says so", async () => {
    giveBoth([projects(entry, project("Kiln"))]);
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(sections(container)).toEqual([["All projects1", "Kiln"]]));
    giveBoth([{ id: "projects", name: "Projects", status: "unavailable" }]);
    await read();
    expect(view.getByText("Projects did not answer.")).toBeTruthy();
    expect(view.queryByText("This item is not available")).toBeNull();
  });
});

const button = (view: ReturnType<typeof within>) => view.queryAllByRole("button", { name: "New project" });
/** The two routes of the form. Other requests keep the answers of this file. */
function formRoutes(at = "", agentId = "lead") {
  const sent: [string, unknown][] = [];
  const base = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `/api${at}/projects/new`) return Response.json({ chooseFolder: false, leads: [{ id: "project-lead", name: "Project Lead" }] });
    if (url === `/api${at}/projects`) {
      sent.push([url, JSON.parse(String(init!.body))]);
      return Response.json({ id: "p1", leadAgentId: agentId, threadId: "t-9" });
    }
    return base(input, init);
  }));
  return sent;
}
const dialog = () => within(document.body).findByRole("dialog", { name: "New project" });
const create = async (name: string) => {
  const form = within(await dialog());
  fireEvent.input(form.getByLabelText("Name"), { target: { value: name } });
  const submit = () => form.getByRole("button", { name: "Create project" }) as HTMLButtonElement;
  await vi.waitFor(() => expect(submit().disabled).toBe(false));
  submit().click();
};
const allowed = (...items: object[]) => ({ ...projects(...items), newProject: true });

describe("New project on the page of a list", () => {
  it("creates from the header and opens the chat", async () => {
    give(allowed(entry, project("Kiln")));
    const sent = formRoutes();
    const { view, container } = await mount(listPath);
    (await within(container.querySelector("header")!).findByRole("button", { name: "New project" })).click();
    await create("Orchard");
    await vi.waitFor(() => expect(view.getByText("Chat page")).toBeTruthy());
    expect(location.pathname + location.search).toBe("/chat/lead?thread=t-9");
    expect(sent).toEqual([["/api/projects", { title: "Orchard", lead: "project-lead" }]]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("has the button below the empty line, which creates too", async () => {
    give(allowed(entry));
    const sent = formRoutes();
    const { view } = await mount(listPath);
    const empty = await vi.waitFor(() => view.getByText("No projects yet"));
    expect(button(view)).toHaveLength(2);
    const below = button(view)[1]!;
    expect(empty.compareDocumentPosition(below)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    below.click();
    await create("Orchard");
    await vi.waitFor(() => expect(view.getByText("Chat page")).toBeTruthy());
    expect(sent).toEqual([["/api/projects", { title: "Orchard", lead: "project-lead" }]]);
  });

  it("stays on the page after Cancel", async () => {
    give(allowed(entry, project("Kiln")));
    formRoutes();
    const { view } = await mount(listPath);
    (await view.findByRole("button", { name: "New project" })).click();
    within(await dialog()).getByRole("button", { name: "Cancel" }).click();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(location.pathname).toBe(listPath);
    expect(view.getByRole("heading", { level: 3, name: "Kiln" })).toBeTruthy();
  });

  it("brings the button and takes it away when the right changes, and keeps an open form", async () => {
    give(projects(entry));
    formRoutes();
    const { view } = await mount(listPath);
    await vi.waitFor(() => expect(view.getByText("No projects yet")).toBeTruthy());
    expect(button(view)).toHaveLength(0);
    give(allowed(entry));
    changed();
    await vi.waitFor(() => expect(button(view)).toHaveLength(2));
    button(view)[0]!.click();
    await dialog();
    give(projects(entry));
    changed();
    await vi.waitFor(() => expect(button(view)).toHaveLength(0));
    expect(await dialog()).toBeTruthy();
  });

  it("has no button during impersonation", async () => {
    setImpersonationStatus({ active: true } as never);
    give(allowed(entry));
    const { view } = await mount(listPath);
    await vi.waitFor(() => expect(view.getByText("No projects yet")).toBeTruthy());
    expect(button(view)).toHaveLength(0);
  });

  it("creates on a linked gateway when only it allows a project", async () => {
    giveBoth([projects(entry)], { gateway: "Mac-Studio", status: "ok", extensions: [allowed()] });
    const sent = formRoutes("/relay/gateways/Mac-Studio/api", "scout");
    const { view } = await mount(listPath);
    await vi.waitFor(() => expect(button(view)).toHaveLength(2));
    button(view)[0]!.click();
    await create("Orchard");
    await vi.waitFor(() => expect(view.getByText("Chat page")).toBeTruthy());
    expect(location.pathname + location.search).toBe("/chat/scout%40Mac-Studio?thread=t-9");
    expect(sent).toEqual([["/api/relay/gateways/Mac-Studio/api/projects", { title: "Orchard", lead: "project-lead" }]]);
  });

  it("has only the header button while a gateway does not answer", async () => {
    giveBoth([allowed(entry)], { gateway: "Mac-Studio", status: "ok", extensions: [projects(project("Barn", {}, "scout@Mac-Studio"))] });
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(view.getByRole("heading", { level: 3, name: "Barn" })).toBeTruthy());
    giveBoth([allowed(entry)], away);
    changed();
    await vi.waitFor(() => expect(view.getByText("Mac-Studio did not answer.")).toBeTruthy());
    expect(button(view)).toHaveLength(1);
    expect(container.querySelector("header")!.contains(button(view)[0]!)).toBe(true);
  });

  it("has no button on the list of another extension", async () => {
    const jars = { type: "list", id: "all", key: "ext//pantry/list/all", title: "Jars", list: "jar" };
    give({ ...pantry([jars]), types: [{ id: "list", name: "Jar list" }, { id: "jar", name: "Jar" }] }, allowed());
    const { view } = await mount("/items/pantry/list/all");
    await vi.waitFor(() => expect(view.getByText("No jars yet")).toBeTruthy());
    expect(button(view)).toHaveLength(0);
  });
});

describe("the edges of a list page", () => {
  const theirs = (...items: object[]) => ({ gateway: "Mac-Studio", status: "ok", extensions: [projects(...items)] });
  const read = async () => { changed(); await settle(); };

  it("names an older linked gateway whose items were the only ones and that does not answer", async () => {
    giveBoth([projects(entry)], theirs(project("Barn", {}, "scout@Mac-Studio")));
    const { view, container } = await mount(listPath);
    await vi.waitFor(() => expect(sections(container)).toEqual([["All projects1", "Barn"]]));
    giveBoth([projects(entry)], { gateway: "Mac-Studio", status: "unavailable" });
    await read();
    expect(view.getByText("Mac-Studio did not answer.")).toBeTruthy();
    expect(view.queryByText("No projects yet")).toBeNull();
    giveBoth([projects(entry)], theirs());
    await read();
    expect(view.getByText("No projects yet")).toBeTruthy();
  });

  it("keeps the local page of an item when a linked list has its address", async () => {
    const paged = { type: "list", id: "all", key: "ext//projects/list/all", title: "Local page", path: "/x/projects/all" };
    giveBoth([projects(paged)], theirs(entry));
    const { frame, framed } = await mount(listPath);
    await framed("/x/projects/all");
    const first = frame();
    giveBoth([{ id: "projects", name: "Projects", status: "unavailable" }], theirs(entry));
    await read();
    expect(frame()).toBe(first);
  });

  it("shows no empty line for tasks that are not known", async () => {
    giveBoth([projects(entry, project("Kiln", { workers: 2 }))]);
    const { view } = await mount(listPath);
    const row = await vi.waitFor(() => view.getByRole("link", { name: /Kiln/ }));
    expect([...row.querySelectorAll("p")].map((line) => line.textContent)).toEqual(["2 workers"]);
  });

  it("opens the page of an item with a path, without an agent, and goes when its list is gone", async () => {
    giveBoth([projects(entry, { type: "project", id: "map", key: "ext//projects/project/map", title: "Map", path: "/x/projects/map" })]);
    const { view } = await mount(listPath);
    const row = await vi.waitFor(() => view.getByRole("link", { name: /Map/ }));
    expect(row.textContent).toBe("Map");
    expect(row.getAttribute("href")).toBe("/items/projects/project/map");
    giveBoth([projects()]);
    await read();
    expect(view.getByText("This item is not available")).toBeTruthy();
    giveBoth([projects(entry)]);
    await read();
    expect(view.getByText("No projects yet")).toBeTruthy();
  });
});
