// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/dom";
import { createSignal, Show, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetSidebarArrangementForTests } from "../../lib/sidebar-arrangement";
import type { Arrangement } from "../../lib/arrangement";
import { SidebarList } from "./SidebarList";
import type { SidebarItem, SidebarSource } from "./items";

/** A kind of item that the app does not have. */
function recipes(items: { id: string; name: string; unread?: boolean; working?: boolean }[]): SidebarSource {
  const all = new Map(items.map((recipe): [string, SidebarItem] => ["recipe/" + recipe.id, {
    key: "recipe/" + recipe.id, name: recipe.name, face: { icon: "file" }, href: "/recipes/" + recipe.id,
    unread: recipe.unread === true, working: recipe.working === true, selected: false,
  }]));
  return { keys: () => [...all.keys()], item: (key) => all.get(key) };
}

function Menu(props: { label: string; children: JSX.Element; trigger?: JSX.Element; openWith?: (open: () => void) => void }) {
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

let dispose: (() => void) | undefined;
let stored: Arrangement;
let writes: Arrangement[];

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  writes = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    if (init?.method === "PUT") writes.push(stored = JSON.parse(String(init.body)));
    return Response.json(stored);
  });
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
  history.replaceState(null, "", "/");
  resetSidebarArrangementForTests();
  resetCapabilitiesForTests();
  vi.restoreAllMocks();
});

async function mount(arrangement: Arrangement, source: SidebarSource) {
  stored = arrangement;
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <Router><Route path="*" component={() =>
    <SidebarList label="Your agents" sources={[() => source]} Menu={Menu} dismissMenu={() => {}} />} /></Router>, container);
  const view = within(container);
  await vi.waitFor(() => expect(view.getByRole("list", { busy: false })).toBeTruthy());
  /** The links and group headings, from top to bottom. */
  const shown = () => [...container.querySelectorAll("a.session-row, .durable-group-heading")]
    .map((element) => element.querySelector(".durable-agent-name, .durable-group-name")!.textContent);
  const menu = (label: string) => {
    view.getByRole("button", { name: label }).click();
    return within(view.getByRole("group", { name: label + " actions" }));
  };
  /** The arrow of a group, which opens and closes it in the list. */
  const arrow = (group: string) => view.getByRole("button", { name: "Show items of " + group });
  return { view, shown, menu, arrow };
}

const soups = () => recipes([{ id: "soup", name: "Soup" }, { id: "pie", name: "Pie", unread: true }, { id: "tart", name: "Tart" }]);
const baking = { id: "baking", name: "Baking", items: ["recipe/pie"] };
const arranged = (): Arrangement => ({
  items: ["recipe/tart", "group/baking", "recipe/soup", "recipe/pie"], pinned: [], groups: [baking],
});

describe("SidebarList with a kind of item that the app does not have", () => {
  it("shows items and groups in one list, in the saved order", async () => {
    const { view, shown } = await mount(arranged(), soups());
    await vi.waitFor(() => expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]));
    expect(view.queryAllByRole("heading")).toEqual([]);
    expect(view.getByRole("button", { name: "New" })).toBeTruthy();
  });

  it("lights its closed group, and else shows the number of its items", async () => {
    const { view, shown, arrow } = await mount({ ...arranged(), groups: [baking, { id: "plain", name: "Plain", items: ["recipe/soup", "recipe/tart"] }] }, soups());
    const group = await view.findByRole("link", { name: /^Baking(?! group)/ });
    arrow("Baking").click();
    expect(group.querySelector(".durable-agent-dot")).toBeTruthy();
    const plain = view.getByRole("link", { name: /^Plain(?! group)/ });
    arrow("Plain").click();
    expect(plain.querySelector(".durable-group-count")?.textContent).toBe("2");
    expect(shown()).not.toContain("Pie");
  });
});

describe("row menus", () => {
  it("pins an item and a group from their menus, and unpins them to their old places", async () => {
    const { view, shown, menu } = await mount(arranged(), soups());
    await vi.waitFor(() => expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]));
    menu("Soup menu").getByRole("button", { name: "Pin" }).click();
    menu("Baking group menu").getByRole("button", { name: "Pin" }).click();
    await vi.waitFor(() => expect(writes.at(-1)?.pinned).toEqual(["recipe/soup", "group/baking"]));
    const pins = within(view.getByRole("region", { name: "Pinned" }));
    expect(pins.getByRole("link", { name: /Soup/ })).toBeTruthy();
    expect(shown().filter((name) => name === "Soup")).toHaveLength(1);
    expect(view.queryByRole("region", { name: "Baking" })).toBeNull();

    // A click on a pinned group opens its page, so its menu has no items.
    expect(pins.getByRole("link", { name: /^Baking(?! group)/ }).getAttribute("href")).toBe("/groups/baking");
    const tileMenu = menu("Baking group menu");
    expect(tileMenu.queryByRole("link", { name: /Pie/ })).toBeNull();
    tileMenu.getByRole("button", { name: "Unpin" }).click();
    menu("Soup menu").getByRole("button", { name: "Unpin" }).click();
    await vi.waitFor(() => expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]));
    await vi.waitFor(() => expect(writes.at(-1)).toEqual(arranged()));
  });

  it("moves an item to a group, out of it, and into a new group at its place", async () => {
    const { view, shown, menu } = await mount(arranged(), soups());
    await vi.waitFor(() => expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]));
    const moveTo = (label: string, name: string) => {
      menu(label).getByRole("button", { name: "Move to group" }).click();
      const open = within(view.getByRole("group", { name: label + " actions" }));
      expect(open.getByText("Move to")).toBeTruthy();
      open.getByRole("button", { name }).click();
    };
    moveTo("Tart menu", "Baking");
    await vi.waitFor(() => expect(writes.at(-1)?.groups[0]!.items).toEqual(["recipe/pie", "recipe/tart"]));
    moveTo("Tart menu", "Out of the group");
    await vi.waitFor(() => expect(writes.at(-1)?.groups[0]!.items).toEqual(["recipe/pie"]));
    moveTo("Soup menu", "New group");
    const field = view.getByRole("textbox", { name: "Group name" });
    fireEvent.input(field, { target: { value: "Supper" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await vi.waitFor(() => expect(shown()).toEqual(["Baking", "Pie", "Tart", "Supper", "Soup"]));
    expect(writes.at(-1)?.groups.at(-1)).toMatchObject({ name: "Supper", items: ["recipe/soup"] });
  });

  it("creates a group at the top from the New menu, renames it and ungroups it", async () => {
    const { view, shown, menu } = await mount(arranged(), soups());
    await vi.waitFor(() => expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]));
    menu("New").getByRole("button", { name: "New group" }).click();
    fireEvent.keyDown(view.getByRole("textbox", { name: "Group name" }), { key: "Escape" });
    expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]);
    expect(writes).toEqual([]);
    menu("New").getByRole("button", { name: "New group" }).click();
    fireEvent.keyDown(view.getByRole("textbox", { name: "Group name" }), { key: "Enter" });
    await vi.waitFor(() => expect(shown()).toEqual(["New group", "Tart", "Baking", "Pie", "Soup"]));
    expect(view.getByText("Drag anything here")).toBeTruthy();

    menu("Baking group menu").getByRole("button", { name: "Rename" }).click();
    const field = view.getByRole("textbox", { name: "Group name" });
    fireEvent.input(field, { target: { value: "Oven" } });
    fireEvent.keyDown(field, { key: "Enter" });
    menu("Oven group menu").getByRole("button", { name: "Ungroup" }).click();
    await vi.waitFor(() => expect(shown()).toEqual(["New group", "Tart", "Pie", "Soup"]));
    await vi.waitFor(() => expect(writes.at(-1)?.items.filter((key) => key.startsWith("recipe/")))
      .toEqual(["recipe/tart", "recipe/pie", "recipe/soup"]));
  });
});

describe("keyboard and failed saves", () => {
  const press = (element: HTMLElement, key: "ArrowUp" | "ArrowDown") => fireEvent.keyDown(element, { key, altKey: true });

  it("steps a row into a group, out of it and past a closed group, and says where it went", async () => {
    const { view, shown } = await mount(arranged(), soups());
    await vi.waitFor(() => expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]));
    const tart = () => view.getByRole("link", { name: /Tart/ });
    press(tart(), "ArrowDown");
    expect(shown()).toEqual(["Baking", "Tart", "Pie", "Soup"]);
    expect(view.getByRole("status").textContent).toBe("Tart moved to position 1 of 2 in Baking.");
    expect(document.activeElement).toBe(tart());
    press(tart(), "ArrowUp");
    expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]);
    expect(view.getByRole("status").textContent).toBe("Tart moved to position 1 of 3.");
    view.getByRole("button", { name: "Show items of Baking" }).click();
    press(tart(), "ArrowDown");
    expect(shown()).toEqual(["Baking", "Tart", "Soup"]);
    // A group passes everything.
    press(view.getByRole("link", { name: /^Baking(?! group)/ }), "ArrowDown");
    expect(shown()).toEqual(["Tart", "Baking", "Soup"]);
    await vi.waitFor(() => expect(view.getByRole("list", { busy: false })).toBeTruthy());
  });

  it.each([
    ["a move", "Couldn't save the new order. Soup went back to its place.",
      (ui: Mounted) => press(ui.view.getByRole("link", { name: /Soup/ }), "ArrowUp")],
    ["a pin", "Couldn't save the pin. Soup went back to its place.",
      (ui: Mounted) => ui.menu("Soup menu").getByRole("button", { name: "Pin" }).click()],
    ["a group pin", "Couldn't save the pin. Baking went back to its place.",
      (ui: Mounted) => ui.menu("Baking group menu").getByRole("button", { name: "Pin" }).click()],
    ["an ungroup", "Couldn't ungroup Baking.",
      (ui: Mounted) => ui.menu("Baking group menu").getByRole("button", { name: "Ungroup" }).click()],
    ["a group rename", "Couldn't rename Baking. It has its old name again.", (ui: Mounted) => {
      ui.menu("Baking group menu").getByRole("button", { name: "Rename" }).click();
      const field = ui.view.getByRole("textbox", { name: "Group name" });
      fireEvent.input(field, { target: { value: "Oven" } });
      fireEvent.keyDown(field, { key: "Enter" });
    }],
  ])("puts %s back when its save fails", async (_name, message, change) => {
    const ui = await mount(arranged(), soups());
    await vi.waitFor(() => expect(ui.shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]));
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 500 }));
    change(ui);
    await vi.waitFor(() => expect(ui.view.getByRole("alert").textContent).toBe(message));
    expect(ui.shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]);
    expect(ui.view.queryByRole("region", { name: "Pinned" })).toBeNull();
  });
});

type Mounted = Awaited<ReturnType<typeof mount>>;

describe("mouse drag", () => {
  /** Rows of 40px from the top, in the order on screen. jsdom has no layout. */
  async function mounted(arrangement = arranged()) {
    const ui = await mount(arrangement, soups());
    await vi.waitFor(() => expect(ui.shown().length).toBeGreaterThan(2));
    const list = ui.view.getByRole("list");
    list.getBoundingClientRect = () => new DOMRect(0, 0, 240, 400);
    const row = (name: string) => [...list.querySelectorAll<HTMLElement>("[data-key]")]
      .find((element) => element.querySelector(".durable-agent-name, .durable-group-name")!.textContent === name)!;
    const layOut = () => list.querySelectorAll<HTMLElement>("[data-key]").forEach((element) => {
      element.getBoundingClientRect = () =>
        new DOMRect(0, [...list.querySelectorAll("[data-key]")].indexOf(element) * 40, 240, 40);
      element.setPointerCapture = () => {};
      element.releasePointerCapture = () => {};
    });
    const pointer = (target: Element, type: string, clientY: number) => fireEvent(target, Object.assign(
      new MouseEvent(type, { bubbles: true, button: 0, clientX: 20, clientY }),
      { pointerId: 1, pointerType: "mouse", isPrimary: true }));
    const drag = (name: string, to: number, finish: "drop" | "escape" | "hold" = "drop") => {
      layOut();
      const source = row(name).querySelector("a, button:not(.durable-group-arrow)")!;
      const from = row(name).getBoundingClientRect().top + 20;
      pointer(source, "pointerdown", from);
      pointer(source, "pointermove", from + 8);
      pointer(source, "pointermove", to);
      if (finish === "escape") fireEvent.keyDown(source, { key: "Escape" });
      if (finish !== "hold") pointer(source, "pointerup", to);
    };
    return { ...ui, drag };
  }

  it("puts an item between any two rows, into a group and out of it", async () => {
    const { drag, shown } = await mounted();
    drag("Soup", 90);
    expect(shown()).toEqual(["Tart", "Baking", "Soup", "Pie"]);
    drag("Soup", 5);
    expect(shown()).toEqual(["Soup", "Tart", "Baking", "Pie"]);
    drag("Soup", 125);
    expect(shown()).toEqual(["Tart", "Baking", "Soup", "Pie"]);
  });

  it("draws the line between rows 8px inside the row", async () => {
    const { drag } = await mounted();
    drag("Soup", 5, "hold");
    const line = document.querySelector<HTMLElement>(".durable-agent-drop-line")!;
    expect([line.style.left, line.style.width]).toEqual(["8px", "224px"]);
  });

  it("puts an item last in a closed group and drags a group between rows", async () => {
    const { drag, shown, view } = await mounted();
    view.getByRole("button", { name: "Show items of Baking" }).click();
    drag("Tart", 60);
    await vi.waitFor(() => expect(writes.at(-1)?.groups[0]!.items).toEqual(["recipe/pie", "recipe/tart"]));
    drag("Baking", 75);
    expect(shown()).toEqual(["Soup", "Baking"]);
  });

  it("changes nothing on Escape or a drop outside", async () => {
    const { drag, shown } = await mounted();
    drag("Soup", 5, "escape");
    drag("Soup", 900);
    expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]);
    expect(writes).toEqual([]);
  });

  it("pins a dragged group and unpins a tile that is dropped in the list", async () => {
    const { shown, view } = await mounted();
    const pointer = (target: Element, type: string, clientY: number) => fireEvent(target, Object.assign(
      new MouseEvent(type, { bubbles: true, button: 0, clientX: 20, clientY }),
      { pointerId: 1, pointerType: "mouse", isPrimary: true }));
    const heading = view.getByRole("link", { name: /^Baking(?! group)/ });
    heading.parentElement!.setPointerCapture = () => {};
    pointer(heading, "pointerdown", 60);
    pointer(heading, "pointermove", 75);
    const zone = view.getByText("Drop here to pin");
    zone.getBoundingClientRect = () => new DOMRect(0, 500, 240, 40);
    pointer(heading, "pointermove", 520);
    pointer(heading, "pointerup", 520);
    await vi.waitFor(() => expect(writes.at(-1)?.pinned).toEqual(["group/baking"]));
    const tile = view.getByRole("link", { name: /^Baking(?! group)/ });
    tile.parentElement!.setPointerCapture = () => {};
    tile.parentElement!.releasePointerCapture = () => {};
    const tart = view.getByRole("link", { name: /Tart/ }).parentElement!;
    tart.getBoundingClientRect = () => new DOMRect(0, 0, 240, 40);
    view.getByRole("link", { name: /Soup/ }).parentElement!.getBoundingClientRect = () => new DOMRect(0, 40, 240, 40);
    view.getByRole("region", { name: "Pinned" }).getBoundingClientRect = () => new DOMRect(0, 500, 240, 40);
    pointer(tile, "pointerdown", 520);
    pointer(tile, "pointermove", 500);
    pointer(tile, "pointermove", 45);
    pointer(tile, "pointerup", 45);
    await vi.waitFor(() => expect(writes.at(-1)?.pinned).toEqual([]));
    expect(shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]);
  });
});

describe("drag and focus edge cases", () => {
  const pointer = (target: Element, type: string, clientY: number) => fireEvent(target, Object.assign(
    new MouseEvent(type, { bubbles: true, button: 0, clientX: 20, clientY }),
    { pointerId: 1, pointerType: "mouse", isPrimary: true }));
  const box = (element: Element, y: number, height = 40) => {
    element.getBoundingClientRect = () => new DOMRect(0, y, 240, height);
    (element as HTMLElement).setPointerCapture = () => {};
    (element as HTMLElement).releasePointerCapture = () => {};
  };
  const drag = (source: Element, from: number, to: number) => {
    pointer(source, "pointerdown", from);
    pointer(source, "pointermove", from + 8);
    pointer(source, "pointermove", to);
  };
  const soupOnly = (pinned: string[]): Arrangement => ({ items: ["recipe/soup", "recipe/tart"], pinned, groups: [] });
  const two = () => recipes([{ id: "soup", name: "Soup" }, { id: "tart", name: "Tart" }]);

  it("ignores a pinned tile that the scrolled pin area hides", async () => {
    const { view } = await mount(soupOnly(["recipe/soup"]), two());
    const tart = await view.findByRole("link", { name: /Tart/ });
    const soup = view.getByRole("link", { name: /Soup/ });
    box(view.getByRole("region", { name: "Pinned" }), 0, 40);
    box(soup.parentElement!, 100);
    box(view.getByRole("list"), 40, 300);
    box(tart.parentElement!, 200);
    drag(tart, 220, 120);
    pointer(tart, "pointerup", 120);
    expect(writes).toEqual([]);
  });

  it("unpins a tile that is dropped in an empty list", async () => {
    const { view } = await mount(soupOnly(["recipe/soup", "recipe/tart"]), two());
    const soup = await view.findByRole("link", { name: /Soup/ });
    box(view.getByRole("region", { name: "Pinned" }), 0, 40);
    box(soup.parentElement!, 0);
    box(view.getByRole("list"), 40, 300);
    drag(soup, 20, 200);
    pointer(soup, "pointerup", 200);
    await vi.waitFor(() => expect(writes.at(-1)?.pinned).toEqual(["recipe/tart"]));
  });

  it("closes a group again when a drag that opened it is cancelled", async () => {
    const { view } = await mount(arranged(), soups());
    const heading = await view.findByRole("button", { name: "Show items of Baking" });
    heading.click();
    const soup = view.getByRole("link", { name: /Soup/ });
    box(view.getByRole("list"), 0, 300);
    box(heading.closest("[data-key]")!, 40);
    box(soup.parentElement!, 120);
    vi.useFakeTimers();
    drag(soup, 140, 60);
    vi.advanceTimersByTime(549);
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    vi.advanceTimersByTime(1);
    expect(heading.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(soup, { key: "Escape" });
    expect(view.getByRole("button", { name: "Show items of Baking" }).getAttribute("aria-expanded")).toBe("false");
    vi.useRealTimers();
  });

  it("keeps the focus on a row whose move into a group fails to save", async () => {
    const { view } = await mount(arranged(), soups());
    const tart = await view.findByRole("link", { name: /Tart/ });
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 500 }));
    fireEvent.keyDown(tart, { key: "ArrowDown", altKey: true });
    await vi.waitFor(() => expect(view.getByRole("alert")).toBeTruthy());
    expect(document.activeElement).toBe(view.getByRole("link", { name: /Tart/ }));
  });
});

describe("touch", () => {
  /** Rows of 40px from the top, in the order on screen: pins first, then the list. jsdom has no layout. */
  async function touched(arrangement = arranged()) {
    const ui = await mount(arrangement, soups());
    await vi.waitFor(() => expect(ui.shown().length).toBeGreaterThan(1));
    const list = ui.view.getByRole("list");
    const all = () => [...document.querySelectorAll<HTMLElement>("[data-key]")];
    const layOut = () => {
      list.getBoundingClientRect = () => new DOMRect(0, 0, 240, 400);
      for (const element of all()) element.getBoundingClientRect = () => new DOMRect(0, all().indexOf(element) * 40, 240, 40);
    };
    const target = (name: string) => {
      layOut();
      const row = all().find((element) => element.querySelector(".durable-agent-name, .durable-group-name")!.textContent === name)!;
      return row.querySelector<HTMLElement>("a, button:not(.durable-group-arrow)")!;
    };
    const pointer = (element: Element, type: string, y: number, pointerId = 1) => fireEvent(element, Object.assign(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: y }),
      { pointerId, pointerType: "touch", isPrimary: pointerId === 1 }));
    /** False when the page must not scroll with the finger. */
    const scrolls = (element: Element) => fireEvent(element, new Event("touchmove", { bubbles: true, cancelable: true }));
    const card = () => document.querySelector<HTMLElement>(".durable-agent-drag-card");
    const menus = () => ui.view.queryAllByRole("group", { name: / menu actions$/ }).map((menu) => menu.getAttribute("aria-label"));
    /** Puts a finger on the item and holds it until it lifts. */
    const lift = (name: string) => {
      const element = target(name);
      const y = element.closest("[data-key]")!.getBoundingClientRect().top + 20;
      pointer(element, "pointerdown", y);
      vi.advanceTimersByTime(300);
      return { element, y };
    };
    /** The release, and the events that a browser sends after a short hold. */
    const release = (element: Element, y: number) => {
      pointer(element, "pointerup", y);
      const released = fireEvent(element, new Event("touchend", { bubbles: true, cancelable: true }));
      const down = vi.fn();
      document.addEventListener("mousedown", down);
      fireEvent(element, new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
      document.removeEventListener("mousedown", down);
      const clicked = vi.fn();
      element.addEventListener("click", clicked);
      fireEvent(element, new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      element.removeEventListener("click", clicked);
      return { released, outside: down.mock.calls.length, clicked: clicked.mock.calls.length };
    };
    vi.useFakeTimers();
    return { ...ui, target, pointer, scrolls, card, menus, lift, release };
  }
  afterEach(() => { vi.useRealTimers(); });

  it.each([["Soup", "Soup menu actions"], ["Baking", "Baking group menu actions"]])(
    "lifts %s after 300 ms, and a release without a move opens its menu and nothing else", async (name, menu) => {
      const ui = await touched();
      const element = ui.target(name);
      ui.pointer(element, "pointerdown", 140);
      vi.advanceTimersByTime(299);
      expect(ui.card()).toBeNull();
      vi.advanceTimersByTime(1);
      expect(ui.card()!.textContent).toContain(name);
      expect(ui.menus()).toEqual([]);
      expect(ui.release(element, 140)).toEqual({ released: false, outside: 0, clicked: 0 });
      expect(ui.card()).toBeNull();
      expect(ui.menus()).toEqual([menu]);
      expect(element.getAttribute("aria-expanded")).not.toBe("false");
      expect(writes).toEqual([]);
    });

  it("opens the menu of a pinned tile and of a pinned group", async () => {
    const ui = await touched({ ...arranged(), pinned: ["recipe/soup", "group/baking"] });
    for (const [name, menu] of [["Soup", "Soup menu actions"], ["Baking", "Baking group menu actions"]] as const) {
      const { element, y } = ui.lift(name);
      ui.release(element, y);
      expect(ui.menus()).toContain(menu);
    }
  });

  it("opens an item on a tap, and leaves a swipe to the scroll", async () => {
    const ui = await touched();
    const soup = ui.target("Soup");
    ui.pointer(soup, "pointerdown", 140);
    ui.pointer(soup, "pointermove", 131);
    expect(ui.scrolls(soup)).toBe(true);
    vi.advanceTimersByTime(600);
    expect(ui.card()).toBeNull();
    ui.pointer(soup, "pointerup", 60);
    expect(ui.menus()).toEqual([]);
    expect(writes).toEqual([]);

    ui.pointer(soup, "pointerdown", 140);
    vi.advanceTimersByTime(100);
    expect(ui.release(soup, 140)).toEqual({ released: true, outside: 1, clicked: 1 });
    expect(ui.menus()).toEqual([]);
  });

  it("drags a lifted row with the card above the finger, and the page does not scroll", async () => {
    const ui = await touched();
    const { element } = ui.lift("Soup");
    expect(ui.scrolls(element)).toBe(false);
    expect(element.closest(".session-row-wrap")!.classList.contains("is-source")).toBe(true);
    ui.pointer(element, "pointermove", 60);
    // jsdom gives the card no size: it is 24px above the finger.
    expect([ui.card()!.style.left, ui.card()!.style.top]).toEqual(["100px", "36px"]);
    ui.pointer(element, "pointermove", 5);
    ui.release(element, 5);
    expect(ui.shown()).toEqual(["Soup", "Tart", "Baking", "Pie"]);
    expect(ui.card()).toBeNull();
    expect(ui.menus()).toEqual([]);
  });

  it("drags a group, and a tile out of the pins", async () => {
    const ui = await touched({ ...arranged(), pinned: ["recipe/soup"] });
    const group = ui.lift("Baking");
    ui.pointer(group.element, "pointermove", 45);
    ui.release(group.element, 45);
    expect(ui.shown()).toEqual(["Soup", "Baking", "Pie", "Tart"]);
    const tile = ui.lift("Soup");
    ui.pointer(tile.element, "pointermove", 230);
    ui.release(tile.element, 230);
    expect(ui.view.queryByRole("region", { name: "Pinned" })).toBeNull();
  });

  it.each([
    ["a release back at the start", (ui: Touched, element: Element) => {
      ui.pointer(element, "pointermove", 5);
      ui.pointer(element, "pointermove", 140);
      ui.release(element, 140);
    }],
    ["a cancelled touch", (ui: Touched, element: Element) => {
      ui.pointer(element, "pointermove", 5);
      ui.pointer(element, "pointercancel", 5);
    }],
    ["a second finger", (ui: Touched, element: Element) => {
      ui.pointer(element, "pointermove", 5);
      ui.pointer(ui.target("Tart"), "pointerdown", 20, 2);
      ui.pointer(element, "pointerup", 5);
    }],
    ["Escape", (ui: Touched, element: Element) => {
      ui.pointer(element, "pointermove", 5);
      fireEvent.keyDown(element, { key: "Escape" });
    }],
    ["a lost window", (ui: Touched, element: Element) => {
      ui.pointer(element, "pointermove", 5);
      fireEvent.blur(window);
    }],
  ])("changes nothing on %s, and leaves no card or mark", async (_name, end) => {
    const ui = await touched();
    end(ui, ui.lift("Soup").element);
    expect(ui.shown()).toEqual(["Tart", "Baking", "Pie", "Soup"]);
    expect(ui.card()).toBeNull();
    expect(document.querySelector(".is-source, .durable-agent-drop-line, .durable-drop-into, .is-dragging")).toBeNull();
    expect(ui.menus()).toEqual([]);
    expect(writes).toEqual([]);
  });

  it.each([
    ["a second finger", (ui: Touched) => ui.pointer(ui.target("Tart"), "pointerdown", 20, 2)],
    ["Escape", (_ui: Touched, element: Element) => fireEvent.keyDown(element, { key: "Escape" })],
    ["a lost window", () => fireEvent.blur(window)],
  ])("does not open the item when %s ends a hold before 300 ms", async (_name, end) => {
    const ui = await touched();
    const soup = ui.target("Soup");
    ui.pointer(soup, "pointerdown", 140);
    end(ui, soup);
    expect(ui.release(soup, 140)).toEqual({ released: false, outside: 0, clicked: 0 });
    expect(ui.menus()).toEqual([]);
  });

  it("opens an item on the tap after a cancelled touch", async () => {
    const ui = await touched();
    const { element, y } = ui.lift("Soup");
    ui.pointer(element, "pointercancel", y);
    const soup = ui.target("Soup");
    ui.pointer(soup, "pointerdown", 140);
    expect(ui.release(soup, 140)).toEqual({ released: true, outside: 1, clicked: 1 });
  });

  it("does not open a second menu for the context menu event of a long press", async () => {
    const ui = await touched();
    const { element, y } = ui.lift("Soup");
    expect(fireEvent.contextMenu(element)).toBe(false);
    expect(ui.menus()).toEqual([]);
    ui.release(element, y);
    expect(ui.menus()).toEqual(["Soup menu actions"]);
  });

  it("lifts nothing while the arrangement is not loaded, and still opens the menu", async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => {}));
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() =>
      <SidebarList label="Your agents" sources={[() => soups()]} Menu={Menu} dismissMenu={() => {}} />} /></Router>, container);
    const view = within(container);
    const soup = await view.findByRole("link", { name: /Soup/ });
    vi.useFakeTimers();
    const touch = (type: string) => fireEvent(soup, Object.assign(new MouseEvent(type, { bubbles: true, button: 0 }),
      { pointerId: 1, pointerType: "touch", isPrimary: true }));
    touch("pointerdown");
    vi.advanceTimersByTime(300);
    expect(document.querySelector(".durable-agent-drag-card")).toBeNull();
    touch("pointerup");
    expect(view.getByRole("group", { name: "Soup menu actions" })).toBeTruthy();
  });
});

type Touched = {
  pointer: (element: Element, type: string, y: number, pointerId?: number) => boolean;
  release: (element: Element, y: number) => unknown;
  target: (name: string) => HTMLElement;
};

describe("the group page from the list", () => {
  it("opens the page by the name, opens and closes by the arrow, and marks the open group", async () => {
    history.replaceState(null, "", "/groups/baking");
    const { view, shown, arrow } = await mount(arranged(), soups());
    await vi.waitFor(() => expect(shown()).toContain("Pie"));
    const heading = view.getByRole("link", { name: /^Baking(?! group)/ });
    expect(heading.getAttribute("href")).toBe("/groups/baking");
    expect(heading.getAttribute("aria-current")).toBe("page");
    expect(arrow("Baking").getAttribute("aria-expanded")).toBe("true");
    arrow("Baking").click();
    expect(arrow("Baking").getAttribute("aria-expanded")).toBe("false");
    expect(shown()).not.toContain("Pie");
    expect(location.pathname).toBe("/groups/baking");
  });

  it("keeps the unread dot on a pinned group while something works", async () => {
    const source = recipes([{ id: "soup", name: "Soup", working: true }, { id: "pie", name: "Pie", unread: true }]);
    const { view } = await mount({ items: ["group/baking"], pinned: ["group/baking"],
      groups: [{ ...baking, items: ["recipe/soup", "recipe/pie"] }] }, source);
    const tile = await view.findByRole("link", { name: /^Baking.*something is working, 1 with new messages/ });
    expect(tile.querySelector(".durable-agent-dot")).toBeTruthy();
    expect(tile.querySelector(".durable-agent-energy")).toBeTruthy();
  });

  it("marks the open pinned group", async () => {
    history.replaceState(null, "", "/groups/baking");
    const { view } = await mount({ ...arranged(), pinned: ["group/baking"] }, soups());
    const tile = await view.findByRole("link", { name: /^Baking(?! group)/ });
    expect(tile.getAttribute("aria-current")).toBe("page");
    expect(tile.classList.contains("active")).toBe(true);
  });

  it.each([
    ["to its first item", ["recipe/pie"], "/recipes/pie"],
    ["to the home page when it is empty", [], "/"],
  ])("leaves the open page on Ungroup, %s, and replaces the address", async (_name, items, path) => {
    history.replaceState(null, "", "/groups/baking");
    const length = history.length;
    const { menu } = await mount({ ...arranged(), groups: [{ ...baking, items }] }, soups());
    await vi.waitFor(() => menu("Baking group menu").getByRole("button", { name: "Ungroup" }).click());
    await vi.waitFor(() => expect(location.pathname).toBe(path));
    expect(history.length).toBe(length);
  });

  it("changes no address on Ungroup from another page", async () => {
    history.replaceState(null, "", "/recipes/soup");
    const { menu } = await mount(arranged(), soups());
    await vi.waitFor(() => menu("Baking group menu").getByRole("button", { name: "Ungroup" }).click());
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(location.pathname).toBe("/recipes/soup");
  });
});
