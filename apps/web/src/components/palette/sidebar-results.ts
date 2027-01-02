/* The items of the sidebar sources as results of the palette. */
import { sidebarArrangement } from "../../lib/sidebar-arrangement";
import type { SidebarHost, SidebarItem, SidebarSourceFactory } from "../sidebar/items";
import type { PaletteResult, ResultSource } from "./results";

function toResult(item: SidebarItem): PaletteResult {
  return {
    key: item.key,
    get name() { return item.name; },
    get face() { return item.face; },
    get large() { return item.palette?.main === true; },
    get what() { return item.about ?? ""; },
    get gateway() { return item.gateway; },
    get unread() { return item.unread; },
    get needsYou() { return item.needsYou === true; },
    get at() { return item.palette?.at; },
    get owner() { return item.palette?.owner; },
    get first() { return item.palette?.main === true; },
    get open() { return item.selected; },
    get href() { return item.href; },
    // As in the sidebar: a row with two lines has no tooltip of its own.
    get title() { return item.gateway ? `Runs on ${item.gateway} (linked gateway)` : item.line ? undefined : item.tooltip; },
    onClick: item.onClick,
  };
}

/** Call it under the owner that ends the sources. */
export function sidebarResults(factories: SidebarSourceFactory[]): ResultSource[] {
  const arrangement = sidebarArrangement();
  // The palette has no rows to move. A closed thread leaves the saved order, as from the group page.
  const host: SidebarHost = {
    root: () => document.body, saving: () => false, lock: () => {}, leave: (_key, _accept, gone) => gone(),
    forget: (key) => arrangement.remove(key), focus: () => {}, announce: () => {},
    dismissMenu: () => {}, refresh: () => void arrangement.read().catch(() => {}),
  };
  return factories.map((factory) => {
    const source = factory(host);
    const known = new WeakMap<SidebarItem, PaletteResult>();
    return {
      results: () => source.keys().flatMap((key) => {
        const item = source.item(key);
        if (!item?.palette) return [];
        // One result for each item, so that its row stays.
        const result = known.get(item) ?? toResult(item);
        known.set(item, result);
        return [result];
      }),
    };
  });
}
