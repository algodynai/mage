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
function recipes(items: { id: string; name: string; unread?: boolean }[]): SidebarSource {
  const all = new Map(items.map((recipe): [string, SidebarItem] => ["recipe/" + recipe.id, {
    key: "recipe/" + recipe.id, name: recipe.name, face: { icon: "file" }, href: "/recipes/" + recipe.id,
    unread: recipe.unread === true, working: false, selected: false,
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
  return { view, shown, menu };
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
    const { view, shown } = await mount({ ...arranged(), groups: [baking, { id: "plain", name: "Plain", items: ["recipe/soup", "recipe/tart"] }] }, soups());
    const group = await view.findByRole("button", { name: /^Baking(?! group)/ });
    group.click();
    expect(group.querySelector(".durable-agent-dot")).toBeTruthy();
    const plain = view.getByRole("button", { name: /^Plain(?! group)/ });
    plain.click();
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

    // A click on a pinned group opens its items.
    pins.getByRole("button", { name: /^Baking(?! group)/ }).click();
    const tileMenu = within(view.getByRole("group", { name: "Baking group menu actions" }));
    expect(tileMenu.getByRole("link", { name: /Pie/ }).getAttribute("href")).toBe("/recipes/pie");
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
    view.getByRole("button", { name: /^Baking(?! group)/ }).click();
    press(tart(), "ArrowDown");
    expect(shown()).toEqual(["Baking", "Tart", "Soup"]);
    // A group passes everything.
    press(view.getByRole("button", { name: /^Baking(?! group)/ }), "ArrowDown");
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
    const drag = (name: string, to: number, finish: "drop" | "escape" = "drop") => {
      layOut();
      const source = row(name).querySelector("a, button")!;
      const from = row(name).getBoundingClientRect().top + 20;
      pointer(source, "pointerdown", from);
      pointer(source, "pointermove", from + 8);
      pointer(source, "pointermove", to);
      if (finish === "escape") fireEvent.keyDown(source, { key: "Escape" });
      pointer(source, "pointerup", to);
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

  it("puts an item last in a closed group and drags a group between rows", async () => {
    const { drag, shown, view } = await mounted();
    view.getByRole("button", { name: /^Baking(?! group)/ }).click();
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
    const heading = view.getByRole("button", { name: /^Baking(?! group)/ });
    heading.parentElement!.setPointerCapture = () => {};
    pointer(heading, "pointerdown", 60);
    pointer(heading, "pointermove", 75);
    const zone = view.getByText("Drop here to pin");
    zone.getBoundingClientRect = () => new DOMRect(0, 500, 240, 40);
    pointer(heading, "pointermove", 520);
    pointer(heading, "pointerup", 520);
    await vi.waitFor(() => expect(writes.at(-1)?.pinned).toEqual(["group/baking"]));
    const tile = view.getByRole("button", { name: /^Baking(?! group)/ });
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
    const heading = await view.findByRole("button", { name: /^Baking(?! group)/ });
    heading.click();
    const soup = view.getByRole("link", { name: /Soup/ });
    box(view.getByRole("list"), 0, 300);
    box(heading.parentElement!, 40);
    box(soup.parentElement!, 120);
    vi.useFakeTimers();
    drag(soup, 140, 60);
    vi.advanceTimersByTime(650);
    expect(heading.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(soup, { key: "Escape" });
    expect(view.getByRole("button", { name: /^Baking(?! group)/ }).getAttribute("aria-expanded")).toBe("false");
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
  it("opens the menu of a tile, of an item and of a group, after a long press", async () => {
    const { view } = await mount({ ...arranged(), pinned: ["recipe/soup", "group/baking"] }, soups());
    const soup = await view.findByRole("link", { name: /Soup/ });
    const baking = view.getByRole("button", { name: /^Baking(?! group)/ });
    vi.useFakeTimers();
    for (const [tile, label] of [[soup, "Soup menu actions"], [baking, "Baking group menu actions"]] as const) {
      fireEvent(tile, Object.assign(new MouseEvent("pointerdown", { bubbles: true }), { pointerType: "touch", isPrimary: true }));
      vi.advanceTimersByTime(499);
      expect(view.queryByRole("group", { name: label })).toBeNull();
      vi.advanceTimersByTime(1);
      expect(view.getByRole("group", { name: label })).toBeTruthy();
    }
    vi.useRealTimers();
  });
});
