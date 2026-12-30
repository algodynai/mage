// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { createSignal, Show } from "solid-js";
import { saveDurableMode } from "../../api/durable-mode";
import { clearCached } from "../../api/cache";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetExtensionItemsForTests } from "../../lib/extension-items";
import { resetSidebarArrangementForTests } from "../../lib/sidebar-arrangement";
import type { Arrangement } from "../../lib/arrangement";
import { setImpersonationStatus } from "../ImpersonationBanner";
import { ToastHost } from "../../lib/toast";
import { DurableAgentList, type SidebarMenuProps } from "../DurableAgentList";
import { GroupPage } from "../group/GroupPage";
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

const agents = [{ id: "connie", name: "Connie", role: "Writer" }];
const plum = { type: "jar", id: "plum jam", key: "ext//pantry/jar/plum%20jam", title: "Plum jam", path: "/x/pantry/jar/plum",
  activityAt: Date.now() - 3_600_000, canRename: true,
  actions: [{ id: "seal", name: "Seal" }, { id: "discard", name: "Throw out", icon: "trash", confirm: "Throw this jar out?" }] };
const figs = { type: "crate", id: "figs", key: "ext//pantry/crate/figs", title: "Figs", path: "/x/pantry/crate/figs", unread: true, working: true };
const pantry = (items: object[] = [plum, figs]) => ({ id: "pantry", name: "Pantry", status: "ok",
  types: [{ id: "jar", name: "Jar", icon: "archive" }, { id: "crate", name: "Crate", icon: "no-such-icon" }],
  entries: [{ name: "New jar", icon: "plus", path: "/x/pantry/new" }], items });
const broken = { id: "pantry", name: "Pantry", status: "unavailable" };

let answer: () => Promise<Response> | Response;
let stored: Arrangement;
let posts: unknown[];
let actionError: string | undefined;
let calls: string[];
let dispose: (() => void) | undefined;

const give = (...extensions: object[]) => { answer = () => Response.json({ extensions }); };

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  stored = { items: [], pinned: [], groups: [] };
  posts = []; calls = []; actionError = undefined;
  give(pantry());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs: true });
    if (url === "/api/me/sidebar-extensions") return answer();
    if (url === "/api/me/sidebar-extensions/action") {
      posts.push(JSON.parse(String(init!.body)));
      return actionError ? Response.json({ error: actionError }, { status: 502 }) : Response.json({ ok: true });
    }
    if (url === "/api/me/sidebar-arrangement") {
      if (init?.method === "PUT") stored = JSON.parse(String(init.body));
      return Response.json(stored);
    }
    if (url === "/api/me/agent-activity") return Response.json({ agents: {}, threads: [], threadGateways: {} });
    if (url === "/api/agents") return Response.json(agents);
    if (url === "/api/rooms") return Response.json({ items: [] });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    return Response.json({});
  }));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
  history.replaceState(null, "", "/");
  clearCached();
  resetSidebarArrangementForTests();
  resetExtensionItemsForTests();
  resetCapabilitiesForTests();
  setImpersonationStatus(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(path = "/") {
  await saveDurableMode(true);
  history.replaceState(null, "", path);
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <Router><Route path="*" component={() =>
    <DurableAgentList selectedPath={path} visible screen={{}} now={Date.now()} relativeTime={() => "1h"} Menu={Menu}
      dismissMenu={() => {}} announceFinish={() => {}} />} /></Router>, container);
  const view = within(container);
  await vi.waitFor(() => expect(view.getByRole("link", { name: /Connie/ })).toBeTruthy());
  const row = (name: string) => view.getByRole("link", { name: new RegExp("^" + name) });
  const menu = (label: string) => {
    view.getByRole("button", { name: label }).click();
    return within(view.getByRole("group", { name: label + " actions" }));
  };
  const shown = async (name: string) => vi.waitFor(() => expect(row(name)).toBeTruthy());
  return { container, view, row, menu, shown };
}

describe("extension rows", () => {
  it("shows each item with its icon, time, marks and address", async () => {
    const { row, shown } = await mount("/items/pantry/jar/plum%20jam");
    await shown("Plum jam");
    expect(row("Plum jam").getAttribute("href")).toBe("/items/pantry/jar/plum%20jam");
    expect(row("Plum jam").getAttribute("aria-current")).toBe("page");
    expect(row("Plum jam").textContent).toBe("Plum jam1h");
    expect(row("Plum jam").querySelector(".lucide-archive")).toBeTruthy();
    expect(row("Figs").textContent).toContain(", working");
    expect(row("Figs").querySelector(".lucide-puzzle")).toBeTruthy();
    expect(within(row("Figs")).getByRole("img", { name: "Unread" })).toBeTruthy();
  });
});

describe("reading the items", () => {
  it("shows the agents while the read of the items never ends", async () => {
    answer = () => new Promise<Response>(() => {});
    const { view } = await mount();
    expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull();
  });

  it("reads the order again before a new key shows", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const base = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/api/me/sidebar-arrangement" || init?.method) return base(input, init);
      // As after a restart: the gateway knows the keys only after the read of the items.
      if (++reads === 1) return Response.json({ items: ["agent/connie"], pinned: [], groups: [] });
      await held;
      return Response.json({ items: ["agent/connie", plum.key, figs.key], pinned: [], groups: [] });
    }));
    const { view, container, shown } = await mount();
    await vi.waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull();
    release();
    await shown("Plum jam");
    expect([...container.querySelectorAll(".durable-agent-name")].map((name) => name.textContent)).toEqual(["Connie", "Plum jam", "Figs"]);
  });

  it("hides the items of an unavailable extension, and brings them back after sidebar_changed", async () => {
    const { view, shown } = await mount();
    await shown("Plum jam");
    give(broken);
    window.dispatchEvent(new Event("sidebar-changed"));
    await vi.waitFor(() => expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull());
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    give(pantry());
    window.dispatchEvent(new Event("focus"));
    await shown("Plum jam");
  });

  it("keeps the last list when a read fails as a whole", async () => {
    const { row, shown } = await mount();
    await shown("Plum jam");
    const before = calls.filter((url) => url === "/api/me/sidebar-extensions").length;
    answer = () => new Response(null, { status: 500 });
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(calls.filter((url) => url === "/api/me/sidebar-extensions").length).toBe(before + 1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(row("Plum jam")).toBeTruthy();
  });
});

describe("New and row menus", () => {
  const items = (menu: ReturnType<Awaited<ReturnType<typeof mount>>["menu"]>) =>
    [...menu.getByRole("button", { name: /Pin/ }).parentElement!.children].map((element) => element.textContent).filter(Boolean);

  it("has the entries of extensions before New group", async () => {
    const { menu, shown } = await mount();
    await shown("Plum jam");
    const create = menu("New");
    const link = create.getByRole("link", { name: "New jar" });
    expect(link.getAttribute("href")).toBe("/items/new?entry=%2Fx%2Fpantry%2Fnew");
    expect(link.nextElementSibling?.textContent).toBe("New group");
  });

  it("renames an item, with the name of its type on the field", async () => {
    const { view, menu, shown } = await mount();
    await shown("Plum jam");
    menu("Plum jam menu").getByRole("button", { name: "Rename" }).click();
    const field = view.getByRole("textbox", { name: "Jar name" }) as HTMLInputElement;
    field.value = "Quince";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(posts).toEqual([{ extension: "pantry", type: "jar", id: "plum jam", rename: "Quince" }]));
  });

  it("lists Rename, then the actions, and offers Rename only when the item can", async () => {
    const { menu, shown } = await mount();
    await shown("Plum jam");
    expect(items(menu("Plum jam menu")).slice(-3)).toEqual(["Rename", "Seal", "Throw out"]);
    expect(menu("Figs menu").queryByRole("button", { name: "Rename" })).toBeNull();
  });

  it("runs an action at once, and shows its error in a toast", async () => {
    const { menu, shown } = await mount();
    await shown("Plum jam");
    const stopToasts = render(() => <ToastHost />, document.body.appendChild(document.createElement("div")));
    actionError = "This jar is stuck.";
    menu("Plum jam menu").getByRole("button", { name: "Seal" }).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("This jar is stuck."));
    expect(posts).toEqual([{ extension: "pantry", type: "jar", id: "plum jam", action: "seal" }]);
    stopToasts();
  });

  it("asks before an action with a question, and keeps a failure in the dialog", async () => {
    const { view, menu, shown } = await mount();
    await shown("Plum jam");
    actionError = "This jar is stuck.";
    menu("Plum jam menu").getByRole("button", { name: "Throw out" }).click();
    const dialog = within(view.getByRole("alertdialog", { name: "Throw this jar out?" }));
    expect(posts).toEqual([]);
    dialog.getByRole("button", { name: "Throw out" }).click();
    await vi.waitFor(() => expect(dialog.getByRole("alert").textContent).toBe("This jar is stuck."));
    actionError = undefined;
    dialog.getByRole("button", { name: "Throw out" }).click();
    await vi.waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(posts).toHaveLength(2);
  });

  it("has no entry, Rename or action during impersonation", async () => {
    setImpersonationStatus({ active: true } as never);
    const { menu, shown } = await mount();
    await shown("Plum jam");
    expect(menu("New").queryByRole("link", { name: "New jar" })).toBeNull();
    const row = menu("Plum jam menu");
    expect(row.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(row.queryByRole("button", { name: "Seal" })).toBeNull();
    expect(row.getByRole("button", { name: "Pin" })).toBeTruthy();
  });
});

describe("groups", () => {
  beforeEach(() => {
    stored = { items: [], pinned: [], groups: [{ id: "g1", name: "Autumn", items: [plum.key, figs.key] }] };
    give(pantry([{ ...plum, lastMessage: "Two left" }, figs]));
  });

  it("marks a closed group for a working and an unread item", async () => {
    localStorage.setItem("mage:collapsed-agent-groups", JSON.stringify(["g1"]));
    const { view } = await mount();
    await vi.waitFor(() => expect(view.getByRole("link", { name: /^Autumn/ }).textContent).toContain("something is working"));
    expect(view.getByRole("link", { name: /^Autumn/ }).textContent).toContain("1 with new messages");
  });

  it("shows type, message and state on the group page, and Add has the entry with the group", async () => {
    await saveDurableMode(true);
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() =>
      <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><GroupPage groupId="g1" sources={sidebarSources({
        selectedPath: "/groups/g1", visible: true, screen: {}, now: Date.now(), relativeTime: () => "1h",
      })} /></>}</PageToolbarSlot>} /></Router>, container);
    const view = within(container);
    await vi.waitFor(() => expect(view.getByRole("link", { name: /Plum jam/ }).textContent).toBe("Plum jamJarTwo left1h"));
    expect(view.getByRole("link", { name: /Figs/ }).textContent).toBe("FigsCrateWorking");
    view.getByRole("button", { name: "Add" }).click();
    const entry = await within(document.body).findByRole("link", { name: "New jar" });
    expect(entry.getAttribute("href")).toBe("/items/new?entry=%2Fx%2Fpantry%2Fnew&group=g1");
  });
});

describe("following changes", () => {
  const reads = () => calls.filter((url) => url === "/api/me/sidebar-extensions").length;

  it("reads again every 15 seconds only while an extension is unavailable", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { view, shown } = await mount();
    await shown("Plum jam");
    vi.advanceTimersByTime(15_000);
    expect(reads()).toBe(1);
    give(broken);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull());
    give(pantry());
    vi.advanceTimersByTime(15_000);
    await shown("Plum jam");
  });
});

describe("an extension that changes its answer", () => {
  it("shows no time for a time that is not a date", async () => {
    give(pantry([{ ...plum, activityAt: Date.now() * 1_000_000 }]));
    const { row, shown } = await mount();
    await shown("Plum jam");
    expect(row("Plum jam").textContent).toBe("Plum jam");
  });
});
