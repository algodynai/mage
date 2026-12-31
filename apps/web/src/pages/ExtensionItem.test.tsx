// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/dom";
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
