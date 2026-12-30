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

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  stored = { items: [], pinned: [], groups: [{ id: "g1", name: "Autumn", items: ["agent/connie"] }] };
  writes = [];
  durable = true;
  give(pantry());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/me/durable-mode") return Response.json({ enabled: durable, threadsAsTabs: true });
    if (url === "/api/me/sidebar-extensions") return answer();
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
  dispose = render(() => <><ToastHost /><Router><Route path={["/items/new", "/items/:extension/:type/:id"]} component={() =>
    <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><ExtensionItem /></>}</PageToolbarSlot>} /></Router></>, container);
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
