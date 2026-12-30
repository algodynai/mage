// @vitest-environment jsdom
// ALG-1229 "Testing Decisions": the page with sources and a fake arrangement route.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetSidebarArrangementForTests, sidebarArrangement } from "../../lib/sidebar-arrangement";
import type { Arrangement } from "../../lib/arrangement";
import type { SidebarItem, SidebarSource } from "../sidebar/items";
import * as nova from "../../lib/nova";
import { ToastHost } from "../../lib/toast";
import { PageToolbarSlot } from "../PageToolbar";
import { GroupPage } from "./GroupPage";

type Recipe = { id: string; name: string; unread?: boolean; working?: boolean; about?: string; preview?: string };

/** A kind of item that the app does not have. */
function recipes(items: Recipe[], loaded: () => boolean = () => true): SidebarSource {
  const all = new Map(items.map((recipe): [string, SidebarItem] => ["recipe/" + recipe.id, {
    key: "recipe/" + recipe.id, name: recipe.name, face: { icon: "file" }, href: "/recipes/" + recipe.id,
    unread: recipe.unread === true, working: recipe.working === true, selected: false,
    about: recipe.about, preview: recipe.preview, time: { at: 1_700_000_000_000, label: "4m" },
  }]));
  return { keys: () => [...all.keys()], item: (key) => all.get(key), loaded };
}

const soups = () => recipes([
  { id: "soup", name: "Soup", about: "Starter", preview: "You: more salt" },
  { id: "pie", name: "Pie", unread: true },
  { id: "tart", name: "Tart", working: true },
  { id: "flan", name: "Flan" },
]);
const arranged = (): Arrangement => ({
  items: ["group/baking", "recipe/flan", "group/other"], pinned: ["recipe/pie"],
  groups: [
    { id: "baking", name: "Baking", items: ["recipe/soup", "recipe/pie", "recipe/tart"] },
    { id: "other", name: "Other", items: [] },
  ],
});

let dispose: (() => void) | undefined;
let stored: Arrangement;
let writes: Arrangement[];
let fail: "read" | "save" | undefined;
let held: Promise<void> | undefined;

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  stored = arranged();
  writes = [];
  fail = held = undefined;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    await held;
    const save = init?.method === "PUT";
    if (fail === (save ? "save" : "read")) return Response.json({}, { status: 500 });
    if (save) writes.push(stored = JSON.parse(String(init.body)));
    return Response.json(stored);
  });
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  resetSidebarArrangementForTests();
  resetCapabilitiesForTests();
  vi.restoreAllMocks();
});

function mount(source: SidebarSource, id = "baking") {
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><ToastHost />
    <Router><Route path="*" component={() => <GroupPage groupId={id} sources={[() => source]} />} /></Router>
  </>}</PageToolbarSlot>, container);
  const view = within(container);
  const rows = () => [...container.querySelectorAll<HTMLAnchorElement>("a.group-row")];
  const shown = () => rows().map((row) => row.querySelector(".group-row-name")!.textContent);
  return { view, rows, shown, container };
}

describe("the group page", () => {
  it("lists all items of the group in its order, with the pinned ones, and follows a change", async () => {
    const { view, rows, shown } = mount(soups());
    await vi.waitFor(() => expect(shown()).toEqual(["Soup", "Pie", "Tart"]));
    expect(view.getByRole("heading", { name: "Baking" })).toBeTruthy();
    const [soup, pie, tart] = rows();
    expect(soup!.getAttribute("href")).toBe("/recipes/soup");
    expect(soup!.textContent).toContain("Starter");
    expect(soup!.textContent).toContain("You: more salt");
    expect(soup!.textContent).toContain("4m");
    expect(pie!.querySelector(".group-row-preview")).toBeNull();
    expect(within(pie!).getByRole("img", { name: "Unread" })).toBeTruthy();
    expect(tart!.textContent).toContain("Working");
    expect(tart!.textContent).not.toContain("4m");

    void sidebarArrangement().change((current) => ({ ...current, groups: [
      { id: "baking", name: "Ovens", items: ["recipe/tart", "recipe/soup"] },
    ] }), { message: "", error: "" });
    await vi.waitFor(() => expect(shown()).toEqual(["Tart", "Soup"]));
    expect(view.getByRole("heading", { name: "Ovens" })).toBeTruthy();
    expect(document.title).toContain("Ovens");
  });

  it("shows a skeleton until the order and the items answer, then the empty text", async () => {
    let release!: () => void;
    held = new Promise<void>((resolve) => { release = resolve; });
    const [loaded, setLoaded] = createSignal(false);
    const { view } = mount(recipes([], loaded), "other");
    const empty = () => view.queryByText("Nothing here yet. Add an agent or a room, or drag one onto the group.");
    expect(view.getByRole("status", { name: "Loading group" })).toBeTruthy();
    expect(view.queryByText("This group is gone")).toBeNull();
    release();
    await vi.waitFor(() => expect(view.getByRole("heading", { name: "Other" })).toBeTruthy());
    expect(empty()).toBeNull();
    setLoaded(true);
    expect(empty()).toBeTruthy();
    expect(view.queryByRole("status", { name: "Loading group" })).toBeNull();
  });

  it("says that a group that is not mine is gone, without a name", async () => {
    const { view } = mount(soups(), "nobody");
    await vi.waitFor(() => expect(view.getByText("This group is gone")).toBeTruthy());
    expect(view.getByText("It was ungrouped, or the link is from another person.")).toBeTruthy();
    expect(view.getByRole("link", { name: "Go to Chats" }).getAttribute("href")).toBe("/");
    expect(view.queryByRole("heading", { name: "Baking" })).toBeNull();
    expect(view.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("offers Try again when the order cannot be read", async () => {
    fail = "read";
    const { view, shown } = mount(soups());
    await vi.waitFor(() => expect(view.getByRole("alert").textContent).toContain("could not be loaded"));
    expect(view.queryByText("This group is gone")).toBeNull();
    fail = undefined;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(shown()).toEqual(["Soup", "Pie", "Tart"]));
  });
});

describe("Add", () => {
  const open = async (source: SidebarSource, id = "baking") => {
    const mounted = mount(source, id);
    const add = await vi.waitFor(() => mounted.view.getByRole("button", { name: "Add" }));
    fireEvent.click(add);
    const menu = () => within(within(document.body).getByRole("group", { name: "Add to group" }));
    const listed = () => [...document.querySelectorAll(".group-add-item")].map((item) => item.textContent);
    return { ...mounted, add, menu, listed };
  };
  const pantry = () => ({
    ...soups(),
    entries: (group?: string) => [{ label: "New recipe", icon: "file" as const, order: 1, href: "/recipes/new?group=" + group }],
  });

  it("has the entries of the sources, for this group, and the items that are not in it: the top level first", async () => {
    stored.groups[1]!.items = ["recipe/flan"];
    stored.items = ["group/baking", "group/other"];
    stored.pinned = [];
    const extra = recipes([{ id: "soup", name: "Soup" }, { id: "flan", name: "Flan" }, { id: "roll", name: "Roll" }]);
    const { menu, listed } = await open({ ...extra, entries: pantry().entries });
    expect(menu().getByRole("link", { name: "New recipe" }).getAttribute("href")).toBe("/recipes/new?group=baking");
    expect(menu().getByText("Move to this group")).toBeTruthy();
    expect(listed()).toEqual(["Roll", "FlanOther"]);
    const search = menu().getByRole("searchbox", { name: "Find in the sidebar" });
    await vi.waitFor(() => expect(document.activeElement).toBe(search));
    fireEvent.input(search, { target: { value: "fl" } });
    expect(listed()).toEqual(["FlanOther"]);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.querySelector(".group-add-item")).toBeNull();
  });

  it("moves an item first into the group, out of another group, and the page stays", async () => {
    stored.groups[1]!.items = ["recipe/flan"];
    const { menu, shown } = await open(soups());
    fireEvent.click(menu().getByRole("button", { name: /Flan/ }));
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.groups.map((group) => group.items)).toEqual([["recipe/flan", "recipe/soup", "recipe/pie", "recipe/tart"], []]);
    expect(shown()).toEqual(["Flan", "Soup", "Pie", "Tart"]);
  });

  it("takes a moved item out of the pins, and has no list without an item to move", async () => {
    stored.groups = [{ id: "baking", name: "Baking", items: ["recipe/soup", "recipe/pie", "recipe/tart"] }];
    stored.pinned = ["recipe/flan"];
    const { menu, shown, add } = await open(soups());
    fireEvent.click(menu().getByRole("button", { name: /Flan/ }));
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.pinned).toEqual([]);
    expect(shown()[0]).toBe("Flan");
    fireEvent.click(add);
    expect(menu().queryByText("Move to this group")).toBeNull();
    expect(menu().queryByRole("searchbox")).toBeNull();
  });

  it("puts the item back and says so when the save fails", async () => {
    const { menu, shown } = await open(soups());
    await vi.waitFor(() => expect(shown()).toHaveLength(3));
    fail = "save";
    let release!: () => void;
    held = new Promise<void>((resolve) => { release = resolve; });
    fireEvent.click(menu().getByRole("button", { name: /Flan/ }));
    await vi.waitFor(() => expect(shown()).toEqual(["Flan", "Soup", "Pie", "Tart"]));
    release();
    await vi.waitFor(() => expect(shown()).toEqual(["Soup", "Pie", "Tart"]));
    await vi.waitFor(() => expect(within(document.body).getByText("Couldn't put Flan in the group.")).toBeTruthy());
  });
});

describe("faults that a second view can cause", () => {
  it("offers Try again when a newer read of another view supersedes the page's read and both fail", async () => {
    const replies: Array<() => void> = [];
    vi.mocked(fetch).mockImplementation(() => new Promise((resolve) => {
      replies.push(() => resolve(Response.json({}, { status: 500 })));
    }));
    const { view } = mount(soups());
    const other = sidebarArrangement().read().catch(() => {});
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    for (const reply of replies) reply();
    await other;
    await vi.waitFor(() => expect(view.getByRole("button", { name: "Try again" })).toBeTruthy());
  });

  it("releases the spinner of a working row when the page closes", async () => {
    const release = vi.fn();
    const register = vi.spyOn(nova, "registerNova").mockReturnValue(release);
    const { shown } = mount(soups());
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    expect(shown()).toContain("Tart");
    dispose!();
    dispose = undefined;
    expect(release).toHaveBeenCalledTimes(1);
  });
});
